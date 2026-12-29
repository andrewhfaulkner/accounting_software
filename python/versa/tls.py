"""Localhost TLS certificate for the Versa HTTPS API."""

from __future__ import annotations

import ipaddress
import os
from datetime import datetime, timedelta, timezone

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
    _write_localhost_cert(cert, key)
    try:
        os.chmod(key, 0o600)
    except OSError:
        pass
    return cert, key


def _write_localhost_cert(cert_path: str, key_path: str) -> None:
    """Create a localhost certificate with the bundled cryptography package."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    now = datetime.now(timezone.utc)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1))
        .not_valid_after(now + timedelta(days=825))
        .add_extension(
            x509.SubjectAlternativeName(
                [
                    x509.DNSName("localhost"),
                    x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
                ]
            ),
            critical=False,
        )
        .sign(private_key, hashes.SHA256())
    )
    key_bytes = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.TraditionalOpenSSL,
        encryption_algorithm=serialization.NoEncryption(),
    )
    cert_bytes = certificate.public_bytes(serialization.Encoding.PEM)
    with open(key_path, "wb") as handle:
        handle.write(key_bytes)
    with open(cert_path, "wb") as handle:
        handle.write(cert_bytes)
