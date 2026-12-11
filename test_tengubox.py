import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from tengubox import OPTIONS, Profile, read, save


class ProfileTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.profile = Profile(Path(directory.name))
        self.path = self.profile.settings

    def test_roundtrip(self):
        initial = {
            "env": {"TOKEN": "private", "DISABLE_TELEMETRY": "1"},
            "autoUpdatesChannel": "stable",
            "language": "Русский",
        }
        save(self.path, initial, None)
        before = self.path.read_bytes()
        self.profile.apply()
        self.assertTrue(all(self.profile.status().values()))
        self.assertNotIn("private", self.profile.undo.read_text())
        self.profile.apply()
        self.profile.restore()
        self.assertEqual(self.path.read_bytes(), before)
        self.assertFalse(self.profile.undo.exists())

    def test_preserve_later_edits(self):
        self.profile.apply()
        raw, data = read(self.path)
        data["env"]["EXTRA"] = "untouched"
        data["theme"] = "dark"
        save(self.path, data, raw)
        self.profile.restore()
        self.assertEqual(
            read(self.path)[1], {"env": {"EXTRA": "untouched"}, "theme": "dark"}
        )

    def test_refuse_invalid_or_conflicting_input(self):
        for raw in (
            b"{",
            b'{"env":null}',
            b'{"env":{},"env":{}}',
            b'{"env":{"DISABLE_TELEMETRY":"0"}}',
        ):
            self.path.write_bytes(raw)
            with self.assertRaises((ValueError, TypeError)):
                self.profile.apply()
            self.assertEqual(self.path.read_bytes(), raw)
            self.assertFalse(self.profile.undo.exists())

    def test_edited_preference_blocks_restore(self):
        self.profile.apply()
        raw, data = read(self.path)
        data["env"]["DISABLE_FEEDBACK_COMMAND"] = "0"
        save(self.path, data, raw)
        with self.assertRaises(ValueError):
            self.profile.restore()
        self.assertEqual(read(self.path)[1], data)

    def test_protect_unknown_keys(self):
        save(self.path, {"env": {"OTHER": "1"}}, None)
        save(self.profile.undo, {"added": ["OTHER"], "had_env": True}, None)
        with self.assertRaises(ValueError):
            self.profile.restore()
        self.assertEqual(read(self.path)[1]["env"]["OTHER"], "1")

    def test_interrupted_write_can_be_retried(self):
        save(self.path, {"language": "Русский"}, None)
        initial = self.path.read_bytes()

        def interrupt(path, data, expected):
            if path == self.path:
                raise PermissionError()
            save(path, data, expected)

        with (
            patch("tengubox.save", side_effect=interrupt),
            self.assertRaises(PermissionError),
        ):
            self.profile.apply()
        self.assertEqual(self.path.read_bytes(), initial)
        self.profile.apply()
        self.profile.restore()
        self.assertEqual(self.path.read_bytes(), initial)

    def test_simultaneous_edit(self):
        save(self.path, {"theme": "dark"}, None)
        with self.assertRaises(ValueError):
            save(self.path, {"env": dict.fromkeys(OPTIONS, "1")}, None)
        self.assertEqual(read(self.path)[1], {"theme": "dark"})


if __name__ == "__main__":
    unittest.main()
