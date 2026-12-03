"""Calls one tool of the copied MCP server (e2e/.run/<runid>/app/mcp_server.py) against the TEST backend and prints its answer.

Usage: python mcp_call.py <mcp_server.py path> <tool name> <JSON object of arguments>
YT_SUMMARIZER_URL must name the test backend (the e2e helper sets it; this script refuses the live port 9010).
"""
import asyncio
import importlib.util
import json
import os
import sys

url = os.environ.get("YT_SUMMARIZER_URL", "")
if not url or ":9010" in url:
    sys.exit("mcp_call: YT_SUMMARIZER_URL must point at the e2e test backend, not the live one")

path, tool, args = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
spec = importlib.util.spec_from_file_location("mcp_server_under_test", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
fn = getattr(module, tool)
result = asyncio.run(fn(**args))
sys.stdout.reconfigure(encoding="utf-8")
print(result)
