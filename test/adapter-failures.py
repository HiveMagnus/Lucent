"""Offline Hermes contract for dependency failures. No actual prompt or provider."""
import subprocess
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch


class FailureTests(unittest.TestCase):
    def test_no_false_success_or_cache_mutation(self):
        module = runpy.run_path(str(Path(__file__).parents[1] / "integrations/continuity/__init__.py"))
        hook = module["before_call"]
        hook.__globals__["_same_home"] = lambda: True
        args = dict(user_message="decision set room = den", sender_id="sample", session_id="one", turn_id="turn")
        self.assertIsNone(hook(**{**args, "parent_session_id": "other"}))
        with patch("shutil.which", return_value=None):
            self.assertIn("failed", hook(**args)["context"])
        with patch("shutil.which", return_value="/usr/bin/node"), patch("subprocess.run") as run:
            run.side_effect = subprocess.TimeoutExpired("node", 3)
            self.assertIn("failed", hook(**args)["context"])
            self.assertEqual(set(run.call_args.kwargs["env"]), {"PATH", "LANG"})
            run.side_effect = None
            for reply in ("bad", "null", "{}", '{"events":[],"paused":false,"result":{}}'):
                run.return_value.stdout = reply
                self.assertIn("failed", hook(**args)["context"])
        self.assertFalse(module["_SESSIONS"])


if __name__ == "__main__":
    unittest.main()
