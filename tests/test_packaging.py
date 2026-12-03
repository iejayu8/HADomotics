"""El arranque del add-on: la imagen Docker debe incluir todos los módulos locales."""

from __future__ import annotations

import ast
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADDON = ROOT / "hadomotics"


def _copy_sources(dockerfile: str) -> list[str]:
    sources: list[str] = []
    for raw in re.finditer(r"^COPY\s+(.+)$", dockerfile, re.M):
        args = shlex.split(raw.group(1))
        if len(args) < 2:
            continue
        sources.extend(args[:-1])
    return sources


def _copied_py_files(dockerfile: str) -> set[str]:
    return {src for src in _copy_sources(dockerfile) if src.endswith(".py")}


def _local_imports(py_path: Path, local_names: set[str]) -> set[str]:
    tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in local_names:
                    found.add(top)
        elif isinstance(node, ast.ImportFrom) and node.module:
            top = node.module.split(".")[0]
            if top in local_names:
                found.add(top)
    return found


def test_dockerfile_copies_every_local_python_module():
    """Regresión 3.9.0: energy importaba tariffs, pero el Dockerfile no lo copiaba
    y el add-on moría al arrancar con ModuleNotFoundError."""
    dockerfile = (ADDON / "Dockerfile").read_text(encoding="utf-8")
    copied = _copied_py_files(dockerfile)
    assert "server.py" in copied
    local_names = {p.stem for p in ADDON.glob("*.py")}
    needed = {"server"}
    queue = ["server"]
    seen: set[str] = set()
    while queue:
        name = queue.pop()
        if name in seen:
            continue
        seen.add(name)
        path = ADDON / f"{name}.py"
        if not path.exists():
            continue
        for dep in _local_imports(path, local_names):
            needed.add(dep)
            queue.append(dep)
    missing = {f"{name}.py" for name in needed} - copied
    assert not missing, (
        "El Dockerfile no copia módulos que el servidor importa al arrancar: "
        + ", ".join(sorted(missing))
    )


def test_addon_image_starts_with_upgrade_and_fresh_options(tmp_path):
    """Instalación actualizada desde 3.8.0 (options.json sin claves nuevas)
    e instalación limpia: el servidor se importa y responde."""
    dockerfile = (ADDON / "Dockerfile").read_text(encoding="utf-8")
    app_dir = tmp_path / "app"
    app_dir.mkdir()
    for src in _copy_sources(dockerfile):
        origin = ADDON / src
        dest = app_dir / src
        if origin.is_dir():
            dest.mkdir(parents=True, exist_ok=True)
            for item in origin.rglob("*"):
                rel = item.relative_to(origin)
                target = dest / rel
                if item.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(item.read_bytes())
        elif origin.is_file():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(origin.read_bytes())
        else:
            raise AssertionError(f"El Dockerfile copia {src}, que no existe")

    cases = {
        "upgrade_3_8_0": {
            "log_level": "info",
            "allow_direct_access": False,
            "cors_origins": "",
        },
        "fresh_3_9_1": {
            "log_level": "info",
            "allow_direct_access": False,
            "cors_origins": "",
            "battery_capacity_wh": 8200,
        },
    }
    script = (
        "import json, os, sys\n"
        "import server\n"
        "client = server.app.test_client()\n"
        "client.environ_base['REMOTE_ADDR'] = os.environ.get('INGRESS_SOURCE_IP', '172.30.32.2')\n"
        "client.environ_base['HTTP_X_REMOTE_USER_ID'] = 'demo-user'\n"
        "out = {}\n"
        "for path in ('/', '/energia', '/api/energy/map', '/api/energy/options', '/api/energy/tariffs'):\n"
        "    r = client.get(path)\n"
        "    out[path] = r.status_code\n"
        "sys.stdout.write(json.dumps(out))\n"
    )
    env_base = os.environ.copy()
    env_base.pop("HA_TOKEN", None)
    env_base.pop("SUPERVISOR_TOKEN", None)
    env_base["HA_URL"] = ""
    for name, options in cases.items():
        data = tmp_path / name
        data.mkdir()
        (data / "options.json").write_text(json.dumps(options), encoding="utf-8")
        env = env_base.copy()
        env["DATA_DIR"] = str(data)
        proc = subprocess.run(
            [sys.executable, "-c", script],
            cwd=app_dir,
            env=env,
            check=False,
            capture_output=True,
            text=True,
        )
        assert proc.returncode == 0, (
            f"{name} no arrancó:\nstdout={proc.stdout}\nstderr={proc.stderr}"
        )
        codes = json.loads(proc.stdout)
        assert codes["/"] == 200, codes
        assert codes["/energia"] == 200, codes
        assert codes["/api/energy/map"] == 200, codes
        assert codes["/api/energy/options"] == 200, codes
        # Sin HA las estadísticas no están; el desglose debe responder, no tumbar el proceso.
        assert codes["/api/energy/tariffs"] in {200, 503}, codes
