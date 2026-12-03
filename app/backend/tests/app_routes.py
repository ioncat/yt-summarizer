"""The app's HTTP routes as one flat list, in the order they are matched, for the route-map tests.

FastAPI 0.115 copies every route of an included router into app.routes. Newer FastAPI (0.162, the one in app/backend/.venv) keeps an
included router as one entry that has no `path` and lists its routes through effective_route_contexts(): each context carries the
full path (prefix included) and the original route (methods, name). Both shapes give the same list."""


def flat_routes(routes) -> list[dict]:
    """[{"methods", "path", "name"}] for every route that has methods (mounts and websockets are left out)."""
    out: list[dict] = []
    for route in routes:
        contexts = getattr(route, "effective_route_contexts", None)
        if contexts is not None:                       # an included router (newer FastAPI)
            pairs = [(ctx.original_route, ctx.path) for ctx in contexts()]
        else:
            pairs = [(route, getattr(route, "path", None))]
        for original, path in pairs:
            methods = getattr(original, "methods", None)
            if methods is None:
                continue
            out.append({"methods": sorted(methods), "path": path, "name": getattr(original, "name", "")})
    return out
