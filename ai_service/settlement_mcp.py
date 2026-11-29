"""Read-only MCP server over stdio, scoped to a single synthetic case snapshot.

The parent supplies only the projected evidence, not its Qwen credentials or
database connection. The server exposes no mutation, approval or matching tool.
"""
import json
import os
from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

SNAPSHOT_ENV = 'ROOTSHIFT_MCP_EVIDENCE'
TOOL_NAME = 'get_settlement_evidence'


def build_server(snapshot: dict) -> FastMCP:
    server = FastMCP('ROOTSHIFT Settlement Evidence')

    @server.tool(name=TOOL_NAME, annotations=ToolAnnotations(
        readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False,
    ))
    def get_settlement_evidence(case_id: str) -> dict[str, Any]:
        """Read the ledger record and available settlement candidates for this exact case."""
        if case_id != snapshot['case_id']:
            raise ValueError('Case outside the scope of this evidence session')
        return snapshot

    return server


if __name__ == '__main__':
    build_server(json.loads(os.environ[SNAPSHOT_ENV])).run(transport='stdio')
