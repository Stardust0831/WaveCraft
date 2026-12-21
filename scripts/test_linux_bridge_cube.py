"""Run with unittest discover -s scripts. Set FOX7_CUBE_DIR for real-data coverage."""
import base64
import importlib.util
import itertools
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
import zlib

if __package__:
    from . import linux_bridge, remote_cube
else:
    import linux_bridge
    import remote_cube


def unpack(value, dtype="f"):
    raw = zlib.decompress(base64.b64decode(value))
    return struct.unpack(f"<{len(raw)//4}{dtype}", raw)


def fixture(path, field):
    values = [field(*p) for p in itertools.product(range(5), range(4), range(3))]
    path.write_text("fixture\natomic units\n1 -2 0 0\n-5 1 0 0\n-4 0 1 0\n-3 0 0 1\n"
                    "8 8 0 1 2\n" + " ".join(f"{v}D+00" for v in values))
    return str(path)


class CubeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = fixture(self.root / "quote' $(false).cub", lambda x, y, z: x-2)
        self.color = fixture(self.root / "esp.cube", lambda x, y, z: x+y+z)

    def request(self, op, **opts):
        return dict(action="remote_cube_"+op, remote_path=self.path, **opts)

    def test_header_only(self):
        Path(self.path).write_text("header only\n\n0 1 2 3\n2 1 0 0\n3 0 1 0\n4 0 0 1\n")
        meta = remote_cube.extract(self.request("meta"))
        self.assertEqual(meta["dimensions"], [2, 3, 4])
        self.assertAlmostEqual(meta["origin_angstrom"][0], 0.52917721)
        self.assertAlmostEqual(meta["step_angstrom"][2][2], 0.52917721)
        self.assertEqual(meta["raw_cube_bytes"], Path(self.path).stat().st_size)
        with self.assertRaisesRegex(ValueError, "length"):
            remote_cube.extract(self.request("slice"))

    def test_slices(self):
        self.path = self.color
        for plane, width, height in [("xy", 5, 4), ("xz", 5, 3), ("yz", 4, 3)]:
            req = self.request("slice", plane=plane, slice_index=1)
            result = remote_cube.extract(req, use_numpy=False)
            self.assertEqual(result, remote_cube.extract(req))
            self.assertEqual((result["width"], result["height"]), (width, height))
            self.assertEqual(unpack(result["values"]),
                             tuple(x+y+1 for y in range(height) for x in range(width)))
            self.assertEqual(result["global_max"], 9)
        reduced = remote_cube.extract(self.request("slice", max_dim=2))
        self.assertEqual(unpack(reduced["values"]), (1, 5, 4, 8))

    def test_signed_planes_and_interpolated_esp(self):
        req = self.request("isosurface", isovalue=0.5, color_remote_path=self.color)
        result = remote_cube.extract(req, use_numpy=False)
        self.assertTrue(result["has_negative"])
        for side, sign in [("positive", 1), ("negative", -1)]:
            mesh = result[side]
            self.assertEqual(mesh["vertex_count"], 12)
            self.assertEqual(mesh["triangle_count"], 12)
            self.assertEqual(set(unpack(mesh["indices"], "I")), set(range(12)))
            xyz = unpack(mesh["positions"])
            self.assertEqual(len(set(zip(*[iter(xyz)]*3))), 12)
            self.assertEqual(unpack(mesh["normals"]), (-sign, 0, 0)*12)
            self.assertEqual(unpack(mesh["colors"]), (1, 0.10000000149011612, 0.10000000149011612)*12)
            for i, value in enumerate(unpack(mesh["scalars"])):
                x, y, z = xyz[i*3:i*3+3]
                self.assertEqual(x, 0.5*sign)
                self.assertEqual(value, x+2+y+z)
        req.update(include_negative=False, isovalue=1)
        self.assertIsNone(remote_cube.extract(req)["negative"])

    @unittest.skipUnless(importlib.util.find_spec("numpy"), "NumPy optional")
    def test_numpy_matches_stdlib(self):
        req = self.request("isosurface", isovalue=0.5, color_remote_path=self.color)
        self.assertEqual(remote_cube.extract(req), remote_cube.extract(req, use_numpy=False))

    def test_invalid_requests(self):
        for opts in (dict(slice_index=-1), dict(plane="abc"), dict(max_dim=1025)):
            with self.assertRaises(ValueError):
                remote_cube.extract(self.request("slice", **opts))
        for opts in (dict(max_dim=161), dict(isovalue=float("nan")), dict(isovalue=0)):
            with self.assertRaises(ValueError):
                remote_cube.extract(self.request("isosurface", **opts))
        for key in ("remote_path", "color_remote_path"):
            for path in ("../bad.cube", "/outside.cube", "bad\x00.cub"):
                req = self.request("isosurface", allowed_workdir=str(self.root))
                req[key] = path
                with self.assertRaises(ValueError):
                    linux_bridge.handle_remote_cube(req)
        Path(self.color).write_text(Path(self.color).read_text().replace("-2 0 0", "-3 0 0"))
        with self.assertRaises(ValueError):
            remote_cube.extract(self.request("isosurface", color_remote_path=self.color))

    def test_wsl_and_ssh_stdin(self):
        req = self.request("slice", password="SECRET", is_wsl=True)
        with patch.object(linux_bridge, "run_wsl_argv") as run:
            def execute(argv, distro, timeout, input_bytes):
                self.assertEqual(argv[-2:], ["python3", "-"])
                self.assertNotIn(b"SECRET", input_bytes)
                self.output = subprocess.check_output([sys.executable, "-S", "-"], input=input_bytes)
                return 0, self.output, b""
            run.side_effect = execute
            result = linux_bridge.handle_remote_cube(req)
        self.assertEqual(result["wire_bytes"], len(self.output))
        self.assertEqual(result["compression_ratio"], Path(self.path).stat().st_size / len(self.output))
        self.assertEqual(unpack(result["values"])[:5], (-2, -1, 0, 1, 2))
        client = MagicMock()
        stdin, stdout, stderr = MagicMock(), MagicMock(), MagicMock()
        client.exec_command.return_value = (stdin, stdout, stderr)
        stdout.read.return_value = self.output
        stdout.channel.recv_exit_status.return_value = 0
        with patch.object(linux_bridge, "create_ssh_client", return_value=client):
            self.assertEqual(linux_bridge.handle_remote_cube(dict(req, is_wsl=False)), result)
        self.assertNotIn(self.path, client.exec_command.call_args.args[0])
        self.assertEqual(stdin.write.call_args.args[0], run.call_args.kwargs["input_bytes"])
        stdin.channel.shutdown_write.assert_called_once()
        client.close.assert_called_once()

    @unittest.skipUnless(os.getenv("FOX7_CUBE_DIR"), "Set FOX7_CUBE_DIR for real data")
    def test_fox7(self):
        root = Path(os.environ["FOX7_CUBE_DIR"])
        self.path = str(root / "fox7_density.cube")
        req = self.request("isosurface", color_remote_path=str(root / "fox7_esp.cube"))
        result = remote_cube.extract(req)
        self.assertEqual(result["metadata"]["dimensions"], [91, 96, 56])
        self.assertEqual(result["metadata"]["atom_count"], 14)
        mesh = result["positive"]
        self.assertGreater(mesh["triangle_count"], mesh["vertex_count"])
        self.assertLess(min(unpack(mesh["scalars"])), 0)
        self.assertGreater(max(unpack(mesh["scalars"])), 0)
        self.assertEqual(remote_cube.extract(req, use_numpy=False), result)


if __name__ == "__main__":
    unittest.main()
