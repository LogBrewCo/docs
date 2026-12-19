#!/usr/bin/env python3
"""Verify the documentation logo and favicon against the public brand owner."""

import hashlib
import json
import pathlib
import struct


ROOT = pathlib.Path(__file__).resolve().parents[1]
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def sha256(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def png_identity(path: pathlib.Path) -> tuple[int, int, int]:
    data = path.read_bytes()
    if len(data) < 33 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        raise ValueError(f"{path.relative_to(ROOT)} is not a canonical PNG")
    width, height, _bit_depth, color_type = struct.unpack(">IIBB", data[16:26])
    return width, height, color_type


def check() -> None:
    manifest = json.loads((ROOT / "brand-assets.json").read_text(encoding="utf-8"))
    if manifest.get("schemaVersion") != 1:
        raise ValueError("brand-assets.json has an unsupported schemaVersion")

    expected_paths: set[pathlib.Path] = set()
    for asset in manifest["assets"]:
        relative = pathlib.Path(asset["path"])
        path = ROOT / relative
        expected_paths.add(path)
        if not path.is_file():
            raise ValueError(f"missing approved brand asset: {relative}")
        if sha256(path) != asset["sha256"]:
            raise ValueError(f"brand asset digest drifted: {relative}")
        expected_identity = asset["width"], asset["height"], asset["colorType"]
        if png_identity(path) != expected_identity:
            raise ValueError(f"brand PNG dimensions or alpha contract drifted: {relative}")

    for relative in map(pathlib.Path, manifest["removedPaths"]):
        if (ROOT / relative).exists():
            raise ValueError(f"legacy brand path must stay removed: {relative}")

    candidates = {
        path
        for path in ROOT.rglob("*")
        if path.is_file()
        and path.suffix.lower() in {".ico", ".png", ".svg", ".webp"}
        and ("logbrew" in path.name.lower() or "favicon" in path.name.lower())
    }
    if candidates != expected_paths:
        unexpected = sorted(path.relative_to(ROOT).as_posix() for path in candidates - expected_paths)
        missing = sorted(path.relative_to(ROOT).as_posix() for path in expected_paths - candidates)
        raise ValueError(f"brand asset inventory drifted: unexpected={unexpected}, missing={missing}")

    legacy_hashes = set(manifest["legacySha256"])
    if (legacy := next((path for path in candidates if sha256(path) in legacy_hashes), None)) is not None:
        raise ValueError(f"legacy brand artwork returned at {legacy.relative_to(ROOT)}")

    docs_config = json.loads((ROOT / "docs.json").read_text(encoding="utf-8"))
    font = docs_config.get("fonts", {})
    if font != {"family": "Outfit", "source": "/fonts/Outfit-Variable.woff2", "format": "woff2"}:
        raise ValueError("documentation must use the shared Outfit font")
    if not (ROOT / font["source"].lstrip("/")).is_file():
        raise ValueError("Outfit font is missing")
    css = (ROOT / "style.css").read_text(encoding="utf-8").lower()
    if "geist" in css:
        raise ValueError("retired typography must not override Outfit")
    # Use the same copper and ink mix as links in light mode.
    # Mintlify uses the dark accent as a mark on both backgrounds. Deep amber
    # has 3.49:1 contrast on paper and 4.98:1 on the dark background.
    if docs_config.get("colors") != {"primary": "#783C10", "light": "#F2A20C", "dark": "#C46E0A"}:
        raise ValueError("documentation colors must be the copper and ink mix #783C10, amber #F2A20C, and deep amber #C46E0A")
    if "--lb-lager: #fecb17;" not in css:
        raise ValueError("the primary action and dark focus ring must keep lager #FECB17")
    if docs_config.get("background") != {"color": {"light": "#FBF6EA", "dark": "#14120B"}}:
        raise ValueError("documentation pages must be paper #FBF6EA in light mode and stout #14120B in dark mode")
    # A root-relative logo path loads from a separate image host that many
    # readers in mainland China cannot reach. The docs host reaches them.
    expected_logo = "https://docs.logbrew.co/logo/logbrew-logo-transparent-128.png"
    if docs_config.get("logo") != {
        "light": expected_logo,
        "dark": expected_logo,
        "href": "https://logbrew.co/en",
    }:
        raise ValueError(f"docs.json must use the approved transparent inline logo at {expected_logo}")

    # Every page preloads the logo and the font before its first paint on a phone, so each byte
    # over these limits delays the page text. The header draws the logo 28 px high, so 128 px
    # covers screens up to 4x.
    logo_path = expected_logo.removeprefix("https://docs.logbrew.co/")
    for relative, limit in ((logo_path, 8 * 1024), (font["source"].lstrip("/"), 48 * 1024)):
        size = (ROOT / relative).stat().st_size
        if size > limit:
            raise ValueError(f"{relative} is {size} bytes; every page preloads it, so keep it at {limit} bytes or less")
    if docs_config.get("favicon") != "/favicon-512.png":
        raise ValueError("docs.json must use the approved espresso favicon")


if __name__ == "__main__":
    try:
        check()
    except (OSError, ValueError, json.JSONDecodeError) as error:
        raise SystemExit(f"brand asset check failed: {error}") from error
    print("brand assets ok")
