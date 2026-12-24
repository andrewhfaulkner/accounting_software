"""Localhost TLS certificate for the Versa HTTPS API."""

from __future__ import annotations

import os
import subprocess

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def default_cert_dir() -> str:
    return os.path.join(os.path.expanduser("~"), ".versa", "api-certs")


def generate_localhost_cert(directory: str) -> tuple[str, str]:
    """Return (cert, key) for localhost. Reuse files already in directory."""
    os.makedirs(directory, exist_ok=True)
    cert = os.path.join(directory, "localhost.crt")
    key = os.path.join(directory, "localhost.key")
    if os.path.exists(cert) and os.path.exists(key):
        return cert, key
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-sha256",
            "-days",
            "825",
            "-nodes",
            "-keyout",
            key,
            "-out",
            cert,
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost,IP:127.0.0.1",
        ],
        check=True,
        capture_output=True,
    )
    os.chmod(key, 0o600)
    return cert, key
