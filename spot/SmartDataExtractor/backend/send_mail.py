"""Optional SMTP relay helper invoked by Spot server.js for Campus Mail."""

from __future__ import annotations

from email.message import EmailMessage
import json
import os
import smtplib
import ssl
import sys


def main() -> int:
    payload = json.loads(sys.stdin.read() or "{}")
    host = (os.environ.get("SMTP_HOST") or "").strip()
    user = (os.environ.get("SMTP_USER") or "").strip()
    password = (os.environ.get("SMTP_PASS") or "").strip()
    port = int(os.environ.get("SMTP_PORT") or "587")
    from_addr = (os.environ.get("SMTP_FROM") or user or "noreply@spot.local").strip()
    use_tls = (os.environ.get("SMTP_TLS") or "1").strip() != "0"

    raw_recipients = payload.get("recipients") or []
    recipients = [str(r).strip() for r in raw_recipients if isinstance(r, str) and "@" in r]
    subject = str(payload.get("subject") or "Spot Campus Mail").strip()[:200]
    body = str(payload.get("body") or "").strip()[:5000]
    reply_to = str(payload.get("replyTo") or "").strip()

    if not host or not user or not password:
        print(json.dumps({"configured": False, "attempted": len(recipients), "sent": 0, "failed": 0}))
        return 0

    if not recipients:
        print(json.dumps({"configured": True, "attempted": 0, "sent": 0, "failed": 0}))
        return 0

    sent = 0
    failed = 0
    try:
        ctx = ssl.create_default_context()
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=15, context=ctx)
        else:
            server = smtplib.SMTP(host, port, timeout=15)
            if use_tls:
                server.starttls(context=ctx)
        server.login(user, password)
        try:
            for addr in recipients:
                try:
                    msg = EmailMessage()
                    msg["From"] = from_addr
                    msg["To"] = addr
                    msg["Subject"] = subject
                    if reply_to and "@" in reply_to:
                        msg["Reply-To"] = reply_to
                    msg.set_content(body)
                    server.send_message(msg)
                    sent += 1
                except Exception:
                    failed += 1
        finally:
            try:
                server.quit()
            except Exception:
                pass
    except Exception:
        failed = len(recipients) - sent

    print(json.dumps({"configured": True, "attempted": len(recipients), "sent": sent, "failed": failed}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
