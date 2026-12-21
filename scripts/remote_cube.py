"""Standalone Gaussian Cube preview worker, sent to python3 - by linux_bridge."""
from array import array
import base64
import itertools
import json
import math
import os
import sys
import zlib

# WaveCraft core cube.rs TRI_TABLE, flattened i8 rows (0xff terminates each row).
_TABLE = zlib.decompress(base64.b64decode(
    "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"
    "kpU="
))
TRIANGLES = [_TABLE[i:i + 16].rstrip(b"\xff") for i in range(0, len(_TABLE), 16)]
CORNERS = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
           (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)]
EDGES = [(0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (5, 6),
         (6, 7), (7, 4), (0, 4), (1, 5), (2, 6), (3, 7)]


def pack(buffer):
    if sys.byteorder != "little":
        buffer.byteswap()
    return base64.b64encode(zlib.compress(buffer, 3)).decode("ascii")


def cross(a, b):
    return (a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0])


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def header(f):
    def line():
        data = f.readline(8193)
        if not data or len(data) > 8192:
            raise ValueError("Invalid Cube header")
        return data.decode("utf-8", "replace").strip()

    def fields(n):
        row = line().replace("D", "E").replace("d", "e").split()
        if len(row) < n:
            raise ValueError("Incomplete Cube header")
        return row

    title, comment = line(), line()
    first = fields(4)
    count = int(first[0])
    if abs(count) > 4096 or (len(first) > 4 and int(first[4]) != 1):
        raise ValueError("Preview supports up to 4096 atoms and one scalar per voxel")
    rows = [fields(4) for _ in range(3)]
    sizes = [int(row[0]) for row in rows]
    dims = list(map(abs, sizes))
    total = dims[0] * dims[1] * dims[2]
    if not total or max(dims) > 16384 or total > 512**3 * 4 or min(sizes) < 0 < max(sizes):
        raise ValueError("Invalid or oversized Cube grid")
    scale = 1 if sizes[0] < 0 else 0.529177210903

    def coords(row):
        xyz = [float(v)*scale for v in row]
        if not all(abs(v) < 1e10 for v in xyz):
            raise ValueError("Invalid Cube coordinates")
        return xyz

    origin = coords(first[1:4])
    axes = [coords(r[1:4]) for r in rows]
    if not dot(axes[0], cross(*axes[1:])):
        raise ValueError("Singular Cube grid")
    atoms = []
    for _ in range(abs(count)):
        atom = fields(5)
        atoms.append([abs(int(atom[0])), *coords(atom[2:5])])
    if count < 0 and int(fields(2)[0]) != 1:
        raise ValueError("Multi-orbital cubes are unsupported")
    bounds = []
    for i in range(3):
        delta = [(n-1)*a[i] for a, n in zip(axes, dims)]
        bounds.append([origin[i] + sum(fn(0, d) for d in delta) for fn in (min, max)])
    return dict(title=title, comment=comment, dimensions=dims, origin_angstrom=origin,
                step_angstrom=axes, bounds_angstrom=bounds, atoms=atoms,
                atom_count=len(atoms), voxel_count=total)


def samples(f, meta, grid, np):
    """Scan bounded blocks in Cube (z-fastest) order, retaining only requested points."""
    _, ny, nz = meta["dimensions"]
    xs, ys, zs = grid
    if np is not None:
        offsets = ((np.asarray(xs)[:, None, None]*ny + np.asarray(ys)[:, None])*nz
                   + np.asarray(zs)).ravel()
    else:
        offsets = ((x*ny+y)*nz+z for x, y, z in itertools.product(xs, ys, zs))
        target = next(offsets)
    result = array("f")
    start, lo, hi = 0, math.inf, -math.inf
    while True:
        block = f.read(256 * 1024)
        if not block:
            break
        # End on a token boundary even for a file with no line breaks.
        while not block[-1:].isspace():
            c = f.read(1)
            if not c:
                break
            if len(block) > 256*1024+128:
                raise ValueError("Invalid Cube token")
            block += c
        tokens = block.replace(b"D", b"E").replace(b"d", b"e").split()
        if not tokens:
            continue
        end = start + len(tokens)
        if np is not None:
            values = np.asarray(tokens, dtype=np.float32)
            if not np.isfinite(values).all():
                raise ValueError("Non-finite Cube data")
            take = offsets[len(result):offsets.searchsorted(end)] - start
            result.frombytes(values[take].tobytes())
            lo, hi = min(lo, float(values.min())), max(hi, float(values.max()))
        else:
            values = array("f", map(float, tokens))
            if not all(map(math.isfinite, values)):
                raise ValueError("Non-finite Cube data")
            while target < end:
                result.append(values[target-start])
                target = next(offsets, math.inf)
            lo, hi = min(lo, min(values)), max(hi, max(values))
        start = end
    if start != meta["voxel_count"]:
        raise ValueError("Cube data length does not match header")
    meta.update(min_value=lo, max_value=hi)
    return result


def slice_data(f, meta, req, limit, np):
    plane = req.get("plane", "xy")
    if plane not in ("xy", "xz", "yz"):
        raise ValueError("Invalid slice plane")
    u, v = map("xyz".index, plane)
    w = 3-u-v
    dims = meta["dimensions"]
    k = req.get("slice_index")
    if k is None:
        k = dims[w]//2
    if type(k) is not int or not 0 <= k < dims[w]:
        raise ValueError("Invalid slice index")
    grid = sampling_grid(dims, limit)
    grid[w] = [k]
    data = samples(f, meta, grid, np)
    width, height = len(grid[u]), len(grid[v])
    values = array("f", (data[i*height+j] for j in range(height) for i in range(width)))
    origin, axes = meta["origin_angstrom"], meta["step_angstrom"]
    # Express oblique planes in their two lattice coordinates, in Angstrom.
    normal = cross(axes[u], axes[v])
    lengths = [math.sqrt(dot(a, a)) for a in axes]
    spacing = dot(normal, axes[w])/math.sqrt(dot(normal, normal))
    offsets = [dot(origin, a)/lengths[i] for i, a in enumerate(axes)]
    coord = dot(normal, origin)/math.sqrt(dot(normal, normal)) + k*spacing
    projected = []
    for index, (z, *xyz) in enumerate(meta["atoms"], 1):
        d = [x-o for x, o in zip(xyz, origin)]
        pos = [dot(d, cross(axes[(i+1)%3], axes[(i+2)%3])) /
               dot(axes[i], cross(axes[(i+1)%3], axes[(i+2)%3])) for i in range(3)]
        projected.append(dict(index=index, atomic_number=z, u=offsets[u]+pos[u]*lengths[u],
                              v=offsets[v]+pos[v]*lengths[v], dist_to_plane=abs((pos[w]-k)*spacing)))
    extent = [offsets[i]+j*lengths[i] for i in (u, v) for j in (0, dims[i]-1)]
    return dict(plane=plane, slice_index=k, max_index=dims[w]-1,
                slice_coord_angstrom=coord if spacing > 0 else -coord,
                width=width, height=height, extent=extent,
                u_label=plane[0].upper()+" (Å)", v_label=plane[1].upper()+" (Å)",
                values=pack(values), slice_min=min(values), slice_max=max(values),
                global_min=meta["min_value"], global_max=meta["max_value"],
                projected_atoms=projected)


def sampling_grid(dims, limit):
    return [range(n) if n <= limit else [round(i*(n-1)/(limit-1)) for i in range(limit)]
            for n in dims]


def active_cells(data, shape, level, np):
    nx, ny, nz = shape
    if np is not None:
        field = np.frombuffer(data, dtype=np.float32).reshape(shape)
        cases = np.zeros((nx-1, ny-1, nz-1), dtype=np.uint8)
        for bit, (x, y, z) in enumerate(CORNERS):
            cases |= (field[x:x+nx-1, y:y+ny-1, z:z+nz-1] < level).astype(np.uint8) << bit
        for x in range(nx-1):
            ys, zs = np.nonzero((cases[x] != 0) & (cases[x] != 255))
            for y, z in zip(ys.tolist(), zs.tolist()):
                yield x, y, z, cases[x, y, z]
    else:
        offsets = [(i*ny+j)*nz+k for i, j, k in CORNERS]
        for x, y, z in itertools.product(range(nx-1), range(ny-1), range(nz-1)):
            base = (x*ny+y)*nz+z
            case = 0
            for bit, delta in enumerate(offsets):
                if data[base+delta] < level:
                    case |= 1 << bit
            if case not in (0, 255):
                yield x, y, z, case


def mesh(data, grid, meta, level, color, np):
    shape = tuple(map(len, grid))
    nx, ny, nz = shape
    origin, axes = meta["origin_angstrom"], meta["step_angstrom"]
    reverse = (level < 0) != (dot(axes[0], cross(*axes[1:])) < 0)
    cache = {}
    positions, normals, indices = array("f"), array("f"), array("I")
    scalars = array("f")

    def vertex(edge):
        i, j = EDGES[edge]
        a, b = cells[i], cells[j]
        start, end = ids[i], ids[j]
        t = (level-data[start]) / (data[end]-data[start])
        # Crossings exactly on a corner belong to all incident edges.
        key = start if t == 0 else end if t == 1 else (min(start, end), max(start, end))
        if key in cache:
            return cache[key]
        index = len(cache)
        if index >= 200000:
            raise ValueError("Surface too complex, reduce max_dim")
        cache[key] = index
        p = [axis[s] + t*(axis[e]-axis[s]) for axis, s, e in zip(grid, a, b)]
        positions.extend(origin[d]+sum(p[r]*axes[r][d] for r in range(3)) for d in range(3))
        normals.extend((0, 0, 0))
        if color is not None:
            scalars.append(color[start]+t*(color[end]-color[start]))
        return index

    if meta["min_value"] <= level <= meta["max_value"]:
        for x, y, z, case in active_cells(data, shape, level, np):
            cells = [(x+i, y+j, z+k) for i, j, k in CORNERS]
            ids = [(i*ny+j)*nz+k for i, j, k in cells]
            row = TRIANGLES[case]
            for offset in range(0, len(row), 3):
                a, b, c = map(vertex, row[offset:offset+3])
                if a == b or b == c or c == a:
                    continue
                if reverse:
                    b, c = c, b
                if len(indices) >= 3*400000:
                    raise ValueError("Surface too complex, reduce max_dim")
                indices.extend((a, b, c))
                ab, ac = ([positions[3*i+d]-positions[3*a+d] for d in range(3)] for i in (b, c))
                face = cross(ab, ac)
                for i in (a, b, c):
                    for d in range(3):
                        normals[3*i+d] += face[d]
    for i in range(0, len(normals), 3):
        n = normals[i:i+3]
        length = math.sqrt(dot(n, n)) or 1
        for d in range(3):
            normals[i+d] /= length
    result = dict(positions=pack(positions), normals=pack(normals), indices=pack(indices),
                  vertex_count=len(cache), triangle_count=len(indices)//3)
    if color is not None:
        colors = array("f")
        for s in scalars:
            shade = 1-0.9*min(1, abs(s)/0.05)
            colors.extend((shade, shade, 1) if s < 0 else (1, shade, shade))
        result.update(colors=pack(colors), scalars=pack(scalars))
    return result


def open_cube(path, allowed):
    resolved = os.path.realpath(os.path.expanduser(path))
    if allowed:
        root = os.path.realpath(os.path.expanduser(allowed))
        if os.path.commonpath([resolved, root]) != root:
            raise ValueError("Cube outside allowed work directory")
    if not os.path.isfile(resolved):
        raise ValueError("Cube file not found")
    return open(resolved, "rb")


def extract(req, use_numpy=True):
    action = req["action"]
    allowed = req.get("allowed_workdir")
    with open_cube(req["remote_path"], allowed) as f:
        meta = header(f)
        stats = dict(ok=True, raw_cube_bytes=os.fstat(f.fileno()).st_size)
        if action == "remote_cube_meta":
            return dict(stats, **meta)
        is_slice = action == "remote_cube_slice"
        limit = req.get("max_dim", 512 if is_slice else 112)
        if type(limit) is not int or not 2 <= limit <= (1024 if is_slice else 160):
            raise ValueError("Invalid max_dim")
        np = None
        if use_numpy:
            try:
                import numpy as np
            except ImportError:
                pass
        if is_slice:
            return dict(stats, **slice_data(f, meta, req, limit, np))
        if action != "remote_cube_isosurface":
            raise ValueError("Unknown Cube operation")
        level = array("f", [float(req.get("isovalue", 0.001))])[0]
        if not math.isfinite(level) or level <= 0:
            raise ValueError("Expected a positive finite isovalue")
        grid = sampling_grid(meta["dimensions"], limit)
        data = samples(f, meta, grid, np)
    del meta["atoms"]
    color = None
    if req.get("color_remote_path"):
        with open_cube(req["color_remote_path"], allowed) as f:
            other = header(f)
            if any(meta[k] != other[k] for k in ("dimensions", "origin_angstrom", "step_angstrom")):
                raise ValueError("ESP 映射需要相同的网格、原点和步长")
            color = samples(f, other, grid, np)
            stats.update(color_scale="bwr", color_range=[-0.05, 0.05])
    positive = mesh(data, grid, meta, level, color, np)
    negative = None
    if req.get("include_negative", True) and meta["min_value"] <= -level:
        negative = mesh(data, grid, meta, -level, color, np)
    return dict(stats, metadata=meta, isovalue=level, positive=positive, negative=negative,
                has_negative=bool(negative and negative["triangle_count"]),
                sampled_dimensions=list(map(len, grid)))


def respond(req):
    try:
        result = extract(req)
        print(json.dumps(result, separators=(",", ":"), allow_nan=False))
    except Exception as exc:
        print(json.dumps(dict(ok=False, error=str(exc))))
