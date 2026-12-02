"""Workbench — Orca-style GitHub and Commands panes for Hermes Desktop.

The panes live in desktop/plugin.js; their routes are dashboard/plugin_api.py
(mounted by the dashboard loader via dashboard/manifest.json). The agent side
adds nothing, so register() is a deliberate no-op.
"""


def register(ctx):
    return None
