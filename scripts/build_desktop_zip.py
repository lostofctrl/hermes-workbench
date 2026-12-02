#!/usr/bin/env python3
"""Build dist/workbench-desktop-<version>.zip: the desktop UI half, ready to unzip
into a Hermes Desktop's `desktop-plugins/` folder (Settings → Plugins →
"Open Desktop plugins folder"). Contents: workbench/plugin.js + INSTALL.txt."""

import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
version = re.search(r"^version:\s*(\S+)", (ROOT / "plugin.yaml").read_text(), re.M).group(1)
plugin = (ROOT / "desktop" / "plugin.js").read_text(encoding="utf-8")
if 'const ID = "workbench"' not in plugin:
    sys.exit("desktop/plugin.js does not declare id workbench")

INSTALL = f"""Workbench {version} - desktop UI half

1. In Hermes Desktop: Settings -> Capabilities -> Plugins -> "Open Desktop plugins folder".
2. Unzip this archive INTO that folder, so you get:  desktop-plugins/workbench/plugin.js
   (macOS: ~/.hermes/desktop-plugins/workbench/plugin.js)
3. The app hot-loads it within a few seconds. If not: Cmd/Ctrl+K -> "Reload desktop plugins".
4. Make sure "Workbench" is switched on in Settings -> Plugins.
5. Open the panes: Cmd/Ctrl+K -> "Open GitHub pane" / "Open Commands pane" / "Find file in repo"
   (Cmd+Alt+H / J / P on macOS, Ctrl+Alt+H / J / P on Windows), and "Worktrees" in the sidebar.
   "Open Projects tree" (Cmd/Ctrl+Alt+O) opens beside the Sessions list on the left.
   GitHub and Find open as tabs beside Files; if a saved layout puts one alone, drag it onto Files.

The panes talk to the workbench backend on the Hermes server this app is connected to
(the `workbench` plugin must be installed and enabled there). Updating: replace plugin.js.
"""

out = ROOT / "dist" / f"workbench-desktop-{version}.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("workbench/plugin.js", plugin)
    z.writestr("workbench/INSTALL.txt", INSTALL)
print(out)
