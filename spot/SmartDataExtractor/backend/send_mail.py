"""Real SMTP / Gmail email sender invoked by Spot server.js."""

from __future__ import annotations

from email.message import EmailMessage
from email.utils import formataddr
import json
import os
import re
import smtplib
import socket
import ssl
import sys


def _create_ipv4_socket(host: str, port: int, timeout: float, source_address=None) -> socket.socket:
    infos = socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    last_err: Exception | None = None
    for family, socktype, proto, _canon, sockaddr in infos:
        sock = None
        try:
            sock = socket.socket(family, socktype, proto)
            sock.settimeout(timeout)
            if source_address:
                sock.bind(source_address)
            sock.connect(sockaddr)
            return sock
        except OSError as exc:
            last_err = exc
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass
    if last_err is not None:
        raise last_err
    raise OSError(f"No IPv4 address resolved for {host}:{port}")


class _IPv4SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        return _create_ipv4_socket(host, port, timeout, self.source_address)


class _IPv4SMTP_SSL(smtplib.SMTP_SSL):
    def _get_socket(self, host, port, timeout):
        new_sock = _create_ipv4_socket(host, port, timeout, self.source_address)
        return self.context.wrap_socket(new_sock, server_hostname=self._host)


def _login_smtp(srv: smtplib.SMTP, user: str, password: str) -> None:
    """Authenticate once per socket when server rejects credentials with 535.

    Python's built-in smtplib.SMTP.login() loops through all advertised AUTH
    mechanisms after a 535 rejection. Gmail closes the socket immediately on a
    second AUTH attempt, which masks SMTPAuthenticationError as
    SMTPServerDisconnected.
    """
    srv.ehlo_or_helo_if_needed()
    advertised = str((srv.esmtp_features or {}).get("auth") or "").split()
    preferred = [m for m in ("PLAIN", "LOGIN", "CRAM-MD5") if m in advertised]
    if not preferred:
        srv.login(user, password)
        return
    srv.user, srv.password = user, password
    method = preferred[0]
    method_fn = getattr(srv, "auth_" + method.lower().replace("-", "_"))
    try:
        code, resp = srv.auth(method, method_fn, initial_response_ok=True)
        if code not in (235, 503):
            raise smtplib.SMTPAuthenticationError(code, resp)
    except smtplib.SMTPAuthenticationError as exc:
        if exc.smtp_code == 535 or len(preferred) == 1:
            raise
        srv.login(user, password)


def _connect_and_login(
    host: str,
    port: int,
    use_ssl: bool,
    use_tls: bool,
    prefer_ipv4: bool,
    user: str,
    password: str,
    ctx: ssl.SSLContext,
):
    if use_ssl:
        cls = _IPv4SMTP_SSL if prefer_ipv4 else smtplib.SMTP_SSL
        srv = cls(host, port, local_hostname="localhost", timeout=15, context=ctx)
        srv.ehlo()
    else:
        cls = _IPv4SMTP if prefer_ipv4 else smtplib.SMTP
        srv = cls(host, port, local_hostname="localhost", timeout=15)
        srv.ehlo()
        if use_tls:
            srv.starttls(context=ctx)
            srv.ehlo()
    _login_smtp(srv, user, password)
    return srv


def main() -> int:
    payload = json.loads(sys.stdin.read() or "{}")
    user = str(payload.get("smtpUser") or os.environ.get("SMTP_USER") or "").strip()
    password = str(payload.get("smtpPass") or os.environ.get("SMTP_PASS") or "").strip()
    raw_host = str(payload.get("smtpHost") or os.environ.get("SMTP_HOST") or "").strip()
    if not raw_host and ("@gmail.com" in user.lower() or "@googlemail.com" in user.lower()):
        raw_host = "smtp.gmail.com"
    host = raw_host or "smtp.gmail.com"

    # Google displays 16-char App Passwords in 4-char space-separated groups; strip internal spaces safely
    if "gmail.com" in host.lower() or "@gmail." in user.lower() or "@googlemail." in user.lower():
        compact_pw = re.sub(r"\s+", "", password)
        if len(compact_pw) == 16 and len(password) <= 22:
            password = compact_pw

    try:
        port = int(payload.get("smtpPort") or os.environ.get("SMTP_PORT") or "587")
    except (TypeError, ValueError):
        port = 587

    use_tls = str(payload.get("smtpTls") if payload.get("smtpTls") is not None else os.environ.get("SMTP_TLS", "1")).strip() != "0"
    from_name = str(payload.get("fromName") or "Spot Admin").strip()[:80]
    from_addr = str(payload.get("fromEmail") or os.environ.get("SMTP_FROM") or user).strip()

    raw_recipients = payload.get("recipients") or []
    recipients = list(dict.fromkeys(
        str(r).strip() for r in raw_recipients if isinstance(r, str) and "@" in r
    ))
    subject = str(payload.get("subject") or "Spot Notification").strip()[:200]
    body = str(payload.get("body") or "").strip()[:5000]
    reply_to = str(payload.get("replyTo") or from_addr or user).strip()

    if not user or not password:
        print(json.dumps({
            "configured": False,
            "attempted": len(recipients),
            "sent": 0,
            "failed": len(recipients),
            "error": "Sender email and Gmail/SMTP App Password are required."
        }))
        return 0

    if not recipients:
        print(json.dumps({
            "configured": True,
            "attempted": 0,
            "sent": 0,
            "failed": 0,
            "error": "No valid student email addresses found."
        }))
        return 0

    ctx = ssl.create_default_context()
    attempts: list[tuple[int, bool, bool]] = [(port, port == 465, False)]
    if use_tls:
        if port == 587:
            attempts.extend([
                (587, False, True),   # IPv4 STARTTLS
                (465, True, False),   # Implicit SSL fallback (if 587 is blocked/reset by network)
                (465, True, True),    # IPv4 Implicit SSL fallback
            ])
        elif port == 465:
            attempts.extend([
                (465, True, True),
                (587, False, False),
                (587, False, True),
            ])
        else:
            attempts.append((port, port == 465, True))

    sent = 0
    failed = 0
    used_port = port
    error_msg = ""
    server = None
    last_conn_err: Exception | None = None

    for try_port, try_ssl, try_ipv4 in attempts:
        try:
            server = _connect_and_login(
                host=host,
                port=try_port,
                use_ssl=try_ssl,
                use_tls=use_tls,
                prefer_ipv4=try_ipv4,
                user=user,
                password=password,
                ctx=ctx,
            )
            used_port = try_port
            break
        except smtplib.SMTPAuthenticationError as auth_exc:
            print(json.dumps({
                "configured": True,
                "host": host,
                "port": try_port,
                "fromEmail": from_addr,
                "attempted": len(recipients),
                "sent": 0,
                "failed": len(recipients),
                "error": f"Gmail rejected login ({auth_exc.smtp_code}): verify your Gmail address and 16-character Google App Password (normal Gmail login password will not work; enable 2-Step Verification and generate an App Password in Google Account -> Security)."
            }))
            return 0
        except (smtplib.SMTPServerDisconnected, TimeoutError, OSError, ssl.SSLError, smtplib.SMTPException) as exc:
            last_conn_err = exc
            server = None

    if server is None:
        detail = str(last_conn_err or "Connection closed by remote server")
        print(json.dumps({
            "configured": True,
            "host": host,
            "port": port,
            "fromEmail": from_addr,
            "attempted": len(recipients),
            "sent": 0,
            "failed": len(recipients),
            "error": f"Could not connect to {host} (tried ports {', '.join(str(a[0]) for a in dict.fromkeys((x[0],) for x in attempts))}): {type(last_conn_err).__name__ if last_conn_err else 'Error'} — {detail}. Ensure your network/antivirus allows outbound SMTP (587/465) and 2FA + App Password are enabled."
        }))
        return 0

    try:
        for addr in recipients:
            try:
                msg = EmailMessage()
                msg["From"] = formataddr((from_name, from_addr)) if from_name else from_addr
                msg["To"] = addr
                msg["Subject"] = subject
                if reply_to and "@" in reply_to:
                    msg["Reply-To"] = reply_to
                msg.set_content(body)
                server.send_message(msg)
                sent += 1
            except Exception as exc:
                failed += 1
                if not error_msg:
                    error_msg = f"{type(exc).__name__}: {exc}"
    finally:
        try:
            server.quit()
        except Exception:
            pass

    print(json.dumps({
        "configured": True,
        "host": host,
        "port": used_port,
        "fromEmail": from_addr,
        "attempted": len(recipients),
        "sent": sent,
        "failed": failed,
        "error": error_msg
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
