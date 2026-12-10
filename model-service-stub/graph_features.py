
import pandas as pd
import networkx as nx


GRAPH = [
    'in_deg',
    'out_deg',
    'total_deg',
    'pagerank',
    'clustering',
    'avg_nbr_deg',
    'component_size',
    'community_size'
]


def compute_graph_features(
    transactions,
    edges,
    seed=42
):

    ts_of = transactions.set_index(
        'transaction_id'
    )['time_step']

    src_t = edges['source_id'].map(ts_of)
    dst_t = edges['target_id'].map(ts_of)

    valid = (
        src_t.notna()
        & dst_t.notna()
        & (src_t == dst_t)
        & (edges['source_id'] != edges['target_id'])
    )

    edges_step = edges.loc[valid].drop_duplicates().copy()
    edges_step['time_step'] = src_t.loc[valid]

    parts = []
    community_rows = []
    component_sizes = []
    graphs = {}

    for step, block in transactions.groupby(
        'time_step', sort=True
    ):

        e = edges_step[
            edges_step['time_step'] == step
        ]

        g = nx.from_pandas_edgelist(
            e,
            'source_id',
            'target_id',
            create_using=nx.DiGraph
        )

        g.add_nodes_from(block['transaction_id'])

        u = g.to_undirected()

        graphs[step] = g

        f = pd.DataFrame({
            'transaction_id': list(g.nodes())
        })

        f['in_deg'] = f.transaction_id.map(
            dict(g.in_degree())
        )

        f['out_deg'] = f.transaction_id.map(
            dict(g.out_degree())
        )

        f['total_deg'] = f.in_deg + f.out_deg

        f['pagerank'] = f.transaction_id.map(
            nx.pagerank(g, max_iter=500)
        ) * len(g)

        f['clustering'] = f.transaction_id.map(
            nx.clustering(u)
        )

        f['avg_nbr_deg'] = f.transaction_id.map(
            nx.average_neighbor_degree(u)
        )

        sizes = {
            node: len(comp)
            for comp in nx.connected_components(u)
            for node in comp
        }

        f['component_size'] = f.transaction_id.map(
            sizes
        )

        component_sizes.extend(
            len(comp)
            for comp in nx.connected_components(u)
        )

        communities = (
            nx.community.louvain_communities(
                u, seed=seed
            )
            if u.number_of_edges()
            else [{node} for node in u]
        )

        membership = {
            node: (f'{step}:{i}', len(group))
            for i, group in enumerate(communities)
            for node in group
        }

        f['community_size'] = f.transaction_id.map(
            lambda node: membership[node][1]
        )

        f['community_id'] = f.transaction_id.map(
            lambda node: membership[node][0]
        )

        f['time_step'] = step

        community_rows.extend([
            {
                'transaction_id': node,
                'time_step': int(step),
                'community_id': cid,
                'community_size': size
            }
            for node, (cid, size) in membership.items()
        ])

        parts.append(f)

    graph_df = pd.concat(parts, ignore_index=True)

    community_df = pd.DataFrame(community_rows)

    return graph_df, community_df, component_sizes, graphs
