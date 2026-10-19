"""Exercise the authorization boundary without credentials or a network call."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


PUBLISHER = Path(__file__).with_name('publish-reviewed.py')
SCOPE = ('First-party equivalents of twelve restricted Stalwart management features '
         'and complete RCC navigation, preserving existing mail and infrastructure')


class MailExtensionPublication(unittest.TestCase):
    def run_payload(self, *, requester='7506104055', scope=SCOPE,
                    path='apps/rcc-web/base/deployment.yaml'):
        payload = {
            'authorization': {'sourceMessage': '48479', 'requester': requester, 'scope': scope},
            'files': [{'path': path, 'content': ''}],
        }
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / 'payload.json'
            file.write_text(json.dumps(payload))
            result = subprocess.run([sys.executable, str(PUBLISHER), str(file)],
                                    capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        return result.stderr

    def test_matching_user_scope_and_files_still_require_content_evidence(self):
        self.assertIn('Content-bound conformance evidence is required', self.run_payload())

    def test_another_requester_is_denied_before_credentials(self):
        self.assertIn('bound to Telegram 48479', self.run_payload(requester='other'))

    def test_expanded_scope_is_denied_before_credentials(self):
        self.assertIn('bound to Telegram 48479', self.run_payload(scope='change anything'))

    def test_unrelated_delivery_is_denied_before_credentials(self):
        self.assertIn('bound to Telegram 48479', self.run_payload(path='apps/stalwart/deployment.yaml'))


if __name__ == '__main__':
    unittest.main()
