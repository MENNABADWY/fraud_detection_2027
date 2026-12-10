"""Model inference and graph features for the FraudGuard API."""
import logging
import os
import joblib
import pandas as pd

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from graph_features import compute_graph_features


app = FastAPI(title="FraudGuard ML Service")


MODELS_DIR = os.path.join(os.path.dirname(__file__), 'models')
UPLOAD_DIR = os.environ.get('UPLOAD_DIR', '/data/uploads')

MODEL_FILES = {
    "logistic_regression": {
        "local": "logistic_regression_local.joblib",
        "local_graph": "logistic_regression_local_plus_graph.joblib"
    },

    "random_forest": {
        "local": "random_forest_local.joblib",
        "local_graph": "random_forest_local_plus_graph.joblib",
        "all_reference": "random_forest_all_(reference).joblib"
    },

    "xgboost": {
        "local": "xgboost_local.joblib",
        "local_graph": "xgboost_local_plus_graph.joblib"
    }
}


MODEL_NAMES = {
    "logistic_regression": "Logistic Regression",
    "random_forest": "Random Forest",
    "xgboost": "XGBoost"
}


FEATURE_SETS = {
    "local": "Local",
    "local_graph": "Local + Graph",
    "all_reference": "All (reference)"
}


logger = logging.getLogger(__name__)
ARTIFACTS = {}

for model_name, feature_sets in MODEL_FILES.items():

    for feature_set, filename in feature_sets.items():

        path = os.path.join(MODELS_DIR, filename)

        try:
            ARTIFACTS[(model_name, feature_set)] = joblib.load(path)
        except Exception:
            logger.exception("Unable to load model artifact %s", filename)


# Cache graph features for each running analysis.
GRAPH_CACHE = {}


class PrepareRequest(BaseModel):
    analysisId: str
    transactionsPath: str
    edgesPath: str


class Instance(BaseModel):
    id: str
    timeStep: int
    features: list[float]


class PredictRequest(BaseModel):
    analysisId: str
    model: str
    featureSet: str
    instances: list[Instance]


def validate_path(path):

    real_path = os.path.realpath(path)

    if not real_path.startswith(
        os.path.realpath(UPLOAD_DIR) + os.sep
    ):
        raise HTTPException(400, "Invalid dataset path")

    if not os.path.isfile(real_path):
        raise HTTPException(404, "Dataset file not found")

    return real_path


@app.get("/health")
def health():
    if not ARTIFACTS:
        raise HTTPException(503, "No trained model artifacts could be loaded")
    return {"status": "ok", "loadedVariants": len(ARTIFACTS)}


@app.get("/models")
def list_models():

    result = []

    for model_name, feature_sets in MODEL_FILES.items():

        available_sets = [
            feature_set
            for feature_set in feature_sets
            if (model_name, feature_set) in ARTIFACTS
        ]

        if available_sets:

            result.append({
                "key": model_name,
                "name": MODEL_NAMES[model_name],
                "type": "Supervised classifier",
                "available": True,
                "featureSets": available_sets,
                "thresholds": {
                    feature_set: float(ARTIFACTS[(model_name, feature_set)]["threshold"])
                    for feature_set in available_sets
                    if ARTIFACTS[(model_name, feature_set)].get("threshold") is not None
                }
            })

    return {"models": result}


@app.post("/prepare")
def prepare_graph(req: PrepareRequest):

    tx_path = validate_path(req.transactionsPath)
    edges_path = validate_path(req.edgesPath)

    transactions = pd.read_csv(
        tx_path, dtype=str, keep_default_na=False,
        usecols=lambda column: column.strip() in {"transaction_id", "time_step"}
    )
    transactions.columns = transactions.columns.str.strip()
    transactions["transaction_id"] = transactions["transaction_id"].str.strip()
    transactions["time_step"] = transactions["time_step"].astype(int)

    edges = pd.read_csv(
        edges_path, dtype=str, keep_default_na=False,
        usecols=lambda column: column.strip() in {"source_id", "target_id"}
    )
    edges.columns = edges.columns.str.strip()
    for column in ("source_id", "target_id"):
        edges[column] = edges[column].str.strip()

    graph_df, community_df, component_sizes, graphs = (
        compute_graph_features(
            transactions[
                ["transaction_id", "time_step"]
            ],
            edges,
            seed=42
        )
    )

    graph_records = (
        graph_df
        .set_index("transaction_id")
        .to_dict("index")
    )

    communities = (
        community_df[
            ["community_id", "community_size"]
        ]
        .drop_duplicates()
        .rename(columns={
            "community_id": "communityId",
            "community_size": "size"
        })
        .to_dict("records")
    )

    GRAPH_CACHE[req.analysisId] = {
        "nodes": graph_records,
        "communities": communities,
        "edgeCount": sum(
            g.number_of_edges()
            for g in graphs.values()
        )
    }

    return {
        "analysisId": req.analysisId,
        "nodes": len(graph_records),
        "edgeCount": GRAPH_CACHE[req.analysisId]["edgeCount"],
        "communities": communities
    }


@app.post("/predict")
def predict(req: PredictRequest):

    key = (req.model, req.featureSet)

    if key not in ARTIFACTS:
        raise HTTPException(
            400,
            "Model or feature set is unavailable"
        )

    if req.analysisId not in GRAPH_CACHE:
        raise HTTPException(
            400,
            "Graph has not been prepared"
        )

    artifact = ARTIFACTS[key]

    model = artifact["model"]
    required_features = artifact["features"]

    graph_nodes = GRAPH_CACHE[req.analysisId]["nodes"]

    if not req.instances:
        return model_response(req, [])

    input_rows = []
    graph_rows = []
    for instance in req.instances:

        graph = graph_nodes.get(instance.id)

        if graph is None:
            raise HTTPException(
                400,
                f"Missing graph features for {instance.id}"
            )

        if len(instance.features) != 165:
            raise HTTPException(
                400,
                "Expected 165 transaction features"
            )

        row = {
            f"f{i+1}": value
            for i, value in enumerate(instance.features)
        }

        row.update({
            feature: graph[feature]
            for feature in [
                "in_deg",
                "out_deg",
                "total_deg",
                "pagerank",
                "clustering",
                "avg_nbr_deg",
                "component_size",
                "community_size"
            ]
        })

        input_rows.append(row)
        graph_rows.append(graph)

    input_df = pd.DataFrame(input_rows, columns=required_features)
    positive_class = list(model.classes_).index(1)
    probabilities = model.predict_proba(input_df)[:, positive_class]
    scores = [
        {
            "id": instance.id,
            "score": float(probability),
            "graph": {
                "communityId": graph["community_id"],
                "pagerank": float(graph["pagerank"]),
                "inDegree": int(graph["in_deg"]),
                "outDegree": int(graph["out_deg"]),
                "totalDegree": int(graph["total_deg"]),
                "communitySize": int(graph["community_size"])
            }
        }
        for instance, graph, probability in zip(req.instances, graph_rows, probabilities)
    ]
    return model_response(req, scores)


def model_response(req, scores):
    return {
        "model": MODEL_NAMES[req.model],
        "modelVersion": "1.0",
        "runId": req.analysisId,
        "source": "Real trained model",
        "scores": scores
    }


@app.delete("/graph/{analysis_id}")
def release_graph(analysis_id: str):

    GRAPH_CACHE.pop(analysis_id, None)

    return {"released": True}
