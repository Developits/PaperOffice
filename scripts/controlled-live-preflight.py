#!/usr/bin/env python3
"""Read-only, offline discovery. Never authorizes or transmits a paid request."""
import json
import os
from pathlib import Path
import shutil

HOME = Path.home()
REPO = Path(__file__).resolve().parents[1]


def keys(path):
    if not path.is_file():
        return {}
    return dict(
        line.split('=', 1) for line in path.read_text().splitlines()
        if '=' in line and not line.lstrip().startswith('#')
    )


def main():
    pilot = keys(HOME / '.config/paperoffice-pilot/runtime.env')
    dev = keys(REPO / '.env')
    token_path = HOME / '.hermes/google_token.json'
    token = json.loads(token_path.read_text()) if token_path.is_file() else {}
    scopes = token.get('scopes', token.get('scope', []))
    if isinstance(scopes, str):
        scopes = scopes.split()
    cloud_scopes = {
        'https://www.googleapis.com/auth/cloud-platform',
        'https://www.googleapis.com/auth/cloud-platform.read-only',
        'https://www.googleapis.com/auth/cloud-billing',
        'https://www.googleapis.com/auth/cloud-billing.readonly',
    }
    # Presence is discovery only: it does not validate credentials or permissions.
    report = {
        'status': 'BLOCKED_NO_PAID_TRANSMISSION',
        'authorization_total_eur_cents': 100,
        'paid_transmissions_by_this_preflight': 0,
        'gcloud_installed': bool(shutil.which('gcloud')),
        'adc_file_present': (HOME / '.config/gcloud/application_default_credentials.json').is_file(),
        'cloud_credential_env_present': bool(os.getenv('GOOGLE_APPLICATION_CREDENTIALS')),
        'workspace_cloud_scope_present': bool(set(scopes) & cloud_scopes),
        'development_provider_mode': dev.get('PROVIDER_MODE', '').strip(),
        'pilot_messaging_only': pilot.get('LIVE_MESSAGING_ONLY', '').strip() == 'true',
        'pilot_sensitive_intake_disabled': pilot.get('DIRECT_SENSITIVE_MEDIA_ENABLED', '').strip() == 'false',
        'pilot_allowlist_configured': bool(pilot.get('LIVE_PILOT_WA_ALLOWLIST', '').strip()),
        'pilot_cloud_identity_configured': bool(pilot.get('GOOGLE_APPLICATION_CREDENTIALS_FILE', '').strip()),
        'pilot_project_configured': bool(pilot.get('GCP_PROJECT_ID', '').strip()),
        'pilot_ocr_processor_configured': bool(pilot.get('DOCUMENT_AI_PROCESSOR_ID', '').strip()),
        'pilot_vertex_model_configured': bool(pilot.get('VERTEX_MODEL_ID', '').strip()),
        'paid_execution_enabled_by_this_script': False,
        'billing_linkage_verified': False,
        'trusted_eur_quotes_verified': False,
        'durable_cumulative_100cent_guard_active': False,
    }
    print(json.dumps(report, indent=2, sort_keys=True))
    return 2


if __name__ == '__main__':
    raise SystemExit(main())
