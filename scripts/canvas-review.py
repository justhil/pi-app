# /// script
# requires-python = ">=3.10"
# dependencies = ["sexpdata==1.0.2", "defusedxml==0.7.1"]
# ///
"""Build a self-contained read-only .pi-review snapshot, never an editable project.

uv run scripts/canvas-review.py kicad path/to/root.kicad_sch -o design.pi-review
uv run scripts/canvas-review.py lceda path/to/review.json -o routing.pi-review
uv run scripts/canvas-review.py cad path/to/report.json -o assembly.pi-review
"""
import argparse
import base64
from collections import Counter, defaultdict
import hashlib
import json
import math
import os
from pathlib import Path
from xml.etree import ElementTree as Serializer
import shutil
import struct
import subprocess
import tempfile

from defusedxml import ElementTree as ET
import sexpdata

LIMIT = 192 * 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def children(node, tag):
    return [item for item in node if isinstance(item, list) and item and str(item[0]) == tag]


def child(node, tag):
    return next(iter(children(node, tag)), [])


def prop(node, name):
    return next((v[2] for v in children(node, 'property') if v[1] == name), '')


def read_local(root, file):
    path = file.resolve(strict=True)
    require(path.is_relative_to(root) and path.is_file() and path.stat().st_size <= LIMIT, 'Invalid input path or size')
    return path.read_bytes()


def digest(*inputs):
    # Include source-only changes even if they do not alter the exported graphics.
    return hashlib.sha256(b''.join(hashlib.sha256(data).digest() for data in inputs)).hexdigest()


def row(key, *values):
    return dict(key=key, values=[str(v) if v is not None and v != '' else '—' for v in values])


def table(name, columns, rows, notice=''):
    return dict(id='index', kind='table', title=name, columns=columns, rows=rows, notice=notice)


def drawing(name, title, layers, targets, notice='', calibrated=False):
    frames = []
    for layer in layers:
        root = ET.fromstring(layer['svg'])
        # Serialize the parsed tree, omitting KiCad's external DTD and processing instructions.
        # KiCad adds an export timestamp here, unrelated to the reviewed revision.
        for metadata in root.findall('{http://www.w3.org/2000/svg}title'):
            if (metadata.text or '').startswith('SVG Image created as '):
                root.remove(metadata)
        Serializer.register_namespace('', 'http://www.w3.org/2000/svg')
        layer['svg'] = Serializer.tostring(root, encoding='unicode')
        frame = list(map(float, root.attrib['viewBox'].split()))
        frames.append(frame)
        if calibrated:
            for attr, size in zip(('width', 'height'), frame[2:]):
                value = root.attrib[attr]
                require(value.endswith('mm') and abs(float(value[:-2]) - size) < 0.001, 'Uncalibrated SVG')
    require(frames and all(f == frames[0] for f in frames), 'Inconsistent layer frames')
    x, y, w, h = frames[0]
    require(all(x <= p['x'] <= x + w and y <= p['y'] <= y + h for p in targets), 'Object origin outside export page')
    return dict(id=name, kind='drawing', title=title, layers=layers, bounds=frames[0], targets=targets,
                notice=notice, **({'mmPerUnit': 1} if calibrated else {}))


def target(key, xy, r, layer=None):
    return dict(key=key, x=float(xy[0]), y=float(xy[1]), r=r, **({'layer': layer} if layer else {}))


def pin_text(pins):
    return '  ·  '.join(f'{n}: {net}' for n, net in sorted(pins.items()))


def kicad(source, args):
    root = source.parent
    cli = args.cli or shutil.which('kicad-cli') or Path(os.getenv('LOCALAPPDATA', '')) / 'Programs/KiCad/10.0/bin/kicad-cli.exe'
    cli = Path(cli).resolve(strict=True)
    board = Path(args.board).resolve(strict=True) if args.board else source.with_suffix('.kicad_pcb')
    require(source.suffix == '.kicad_sch' and board.suffix == '.kicad_pcb', 'Expected KiCad schematic and board')
    sch_bytes, pcb_bytes = read_local(root, source), read_local(root, board)
    sch, pcb = (sexpdata.loads(b.decode('utf-8-sig')) for b in (sch_bytes, pcb_bytes))
    require(str(sch[0]) == 'kicad_sch' and str(pcb[0]) == 'kicad_pcb', 'Not a KiCad project')
    # Never present a partial hierarchy as a full project.
    require(not children(sch, 'sheet'), 'Hierarchical schematic: export and review each leaf separately')
    layers = [str(x[1]) for x in child(pcb, 'layers')[1:] if str(x[1]).endswith('.Cu')]
    require(0 < len(layers) <= 32, 'Invalid stack')
    layers += ['Edge.Cuts']
    with tempfile.TemporaryDirectory(prefix='pi-review-kicad-') as tmp:
        work = Path(tmp)
        (work / 'input.kicad_sch').write_bytes(sch_bytes)
        (work / 'input.kicad_pcb').write_bytes(pcb_bytes)

        def export(*options):
            subprocess.run([cli, *options], cwd=work, env={**os.environ, 'KICAD_CONFIG_HOME': tmp},
                           check=True, timeout=90, stdout=subprocess.DEVNULL)

        export('sch', 'export', 'svg', '--exclude-drawing-sheet', '-o', 'sheet', 'input.kicad_sch')
        export('sch', 'export', 'netlist', '--format', 'kicadxml', '-o', 'nets.xml', 'input.kicad_sch')
        schematic = read_local(work, next((work / 'sheet').glob('*.svg'))).decode()
        for i, layer in enumerate(layers):
            export('pcb', 'export', 'svg', '--mode-single', '--layers', layer, '--exclude-drawing-sheet',
                   '--page-size-mode', '1', '--scale', '1', '-o', f'{i}.svg', 'input.kicad_pcb')
        plots = [dict(name=name, svg=read_local(work, work / f'{i}.svg').decode()) for i, name in enumerate(layers)]
        xml = ET.parse(work / 'nets.xml')
    symbols = defaultdict(list)
    for symbol in children(sch, 'symbol'):
        symbols[prop(symbol, 'Reference')].append(symbol)
    pins = defaultdict(dict)
    for net in xml.findall('nets/net'):
        for n in net.findall('node'):
            ref, pin = n.attrib['ref'], n.attrib['pin']
            name = net.attrib['name']
            require(pins[ref].setdefault(pin, name) == name, 'Ambiguous netlist pin')
    comps = xml.findall('components/comp')
    require(len({c.attrib['ref'] for c in comps}) == len(comps), 'Non-unique netlist reference')
    footprints = children(pcb, 'footprint')
    counts = Counter(prop(fp, 'Reference') for fp in footprints)
    fp_index = {prop(fp, 'Reference'): fp for fp in footprints}
    net_names = {n[1]: n[2] for n in children(pcb, 'net') if len(n) > 2}
    board_targets, sheet_targets, rows = [], [], []
    for comp in comps:
        ref = comp.attrib['ref']
        fp = fp_index.get(ref)
        units = symbols[ref]
        ids = (comp.findtext('tstamps') or '').split()
        require(units and len({str(child(s, 'unit')[1:]) for s in units}) == len(units), 'Ambiguous symbol instance')
        if ids:
            require({str(child(s, 'uuid')[1]) for s in units} == set(ids), 'Symbol UUID conflict')
        key = 'symbol:' + str(child(units[0], 'uuid')[1])
        for s in units:
            sheet_targets.append(target(key, child(s, 'at')[1:3], 3.5))
        linked = False
        package = comp.findtext('footprint') or ''
        # Some boards embed only the local footprint name. Never ignore a conflicting library.
        package_matches = fp and package and comp.findtext('value') == prop(fp, 'Value') and (
            fp[1] == package or (':' not in fp[1] and package.rsplit(':', 1)[-1] == fp[1]))
        if package_matches and counts[ref] == 1:
            actual = defaultdict(set)
            for pad in children(fp, 'pad'):
                net = child(pad, 'net')
                if pad[1] and net:
                    actual[str(pad[1])].add(str(net[2] if len(net) > 2 else net_names.get(net[1], net[1])))
            # A numbered pad may have several physical lands. NC names are generated by the exporter.
            def connected(net):
                return bool(net) and not net.startswith('unconnected-(')
            expected = {n: {v} for n, v in pins[ref].items() if connected(v)}
            found = {n: values for n, values in actual.items() if any(connected(v) for v in values)}
            path = child(fp, 'path')
            linked = bool(expected) and expected == found and (not path or path[1].split('/')[-1] in ids)
        if linked:
            at = child(fp, 'at')
            board_targets.append(target(key, at[1:3], 0.85, str(child(fp, 'layer')[1])))
        rows.append(row(key, ref, comp.findtext('value'), package, '↔' if linked else 'Unlinked', pin_text(pins[ref])))
    print(f'KiCad: {len(board_targets)}/{len(rows)} verified placements')
    return digest(sch_bytes, pcb_bytes), [
            drawing('schematic', 'Schematic', [dict(name='SCH', svg=schematic)], sheet_targets, 'Symbol origins'),
            drawing('board', 'PCB', plots, board_targets, calibrated=True),
            table('BOM', ['Ref', 'Value', 'Footprint', 'PCB', 'Pins / nets'], rows)]


def check_reopened_geometry(report):
    # Match the native reviewer's four-decimal mil grid, independent of array order.
    saved, reopened = report['committed'], report['reopened']
    require(all(saved[k] == reopened[k] for k in ('stack', 'rules', 'filled')), 'Board settings changed after reopen')
    delta = report.get('disk_delta')
    if report.get('plan'):
        require(delta and delta['missing'] == delta['unexpected'] == [] and
                delta['actual'] == sum(len(saved['geometry'][k]) for k in ('lines', 'vias')), 'Unverified saved plan')
    for kind, coords in [('components', range(2, 4)), ('lines', range(2, 7 if report.get('plan') else 6)),
                         ('vias', range(1, 3))]:
        def grid(item):
            return tuple(round(x, 4) if i in coords else x for i, x in enumerate(item))
        a, b = (sorted(state['geometry'][kind], key=grid) for state in (saved, reopened))
        require(len(a) == len(b) and all(len(left) == len(right) and all(
            math.isclose(x, y, rel_tol=0, abs_tol=0.000050001) if i in coords else x == y
            for i, (x, y) in enumerate(zip(left, right))) for left, right in zip(a, b)),
            f'{kind} changed after reopen')


def lceda(source, _args):
    raw = read_local(source.parent, source)
    report = json.loads(raw)
    rev = report.get('reopened')
    saved = report.get('committed')
    require(rev and saved and report.get('errors') == [] and report.get('status') == 'native-checks-only',
            'Need a saved and reopened native report')
    # The summary alone cannot establish that these are both sides of the same project.
    project = rev['sch'].get('projectId')
    copper = rev['copper']
    require(isinstance(project, str) and project.strip(), 'Missing project identity')
    require(2 <= len(copper) <= 32 and len(copper) == len(set(copper)), 'Invalid copper stack')
    for state in (saved, rev):
        require(all(state[side].get('projectId') == project for side in ('sch', 'pcb')), 'Different projects')
        check = state['check']
        require(state.get('schPassed') is True and check.get('state') == 'passed' and check.get('totalCount') == 0
                and check.get('failedItems') == 0 and check.get('violations') == [], 'Native checks did not pass')
        require(state['copper'] == copper and all(item[1] in copper for kind in ('components', 'lines')
                for item in state['geometry'][kind]), 'Inconsistent copper layers')
    check_reopened_geometry(report)
    geo = rev['geometry']
    status = str(report['status'])

    def index(state, k):
        data = [c for c in state[k]['components'].values() if c['props'].get('Convert to PCB') != 'no']
        groups = defaultdict(list)
        for c in data:
            groups[c['props'].get('Unique ID')].append(c)
        return groups
    def pins(c):
        found = {}
        for pin in c['pinInfoMap'].values():
            n = str(pin['number']) if pin['number'] is not None else ''
            require(n.strip() and n not in found and isinstance(pin['net'], str), 'Ambiguous pin')
            found[n] = pin['net']
        return found

    sides = [index(state, k) for state in (rev, saved) for k in ('sch', 'pcb')]
    a, b = sides[:2]
    refs = [Counter(c['props'].get('Designator') for group in side.values() for c in group) for side in sides]
    coords = defaultdict(list)
    for item in geo['components']:
        coords[item[0]].append(item)
    rows, targets, conflicts = [], [], []
    for uid in sorted(a.keys() | b.keys(), key=str):
        if not isinstance(uid, str) or not uid.strip() or any(len(side[uid]) != 1 for side in sides):
            conflicts.extend(row('unlinked:' + str(len(conflicts)), c['props'].get('Designator'), 'Ambiguous ID', '', '', '') for c in a[uid] + b[uid])
            continue
        parts = [side[uid][0] for side in sides]
        fields = ['Designator', 'Footprint', 'Supplier Part', 'Manufacturer Part']
        ref, package, code, model = [parts[0]['props'].get(k) for k in fields]
        netlist = pins(parts[0])
        if (not ref or not package or any(counts[ref] != 1 for counts in refs) or len(coords[ref]) != 1
                or not netlist or any(pins(c) != netlist or any(c['props'].get(k) != parts[0]['props'].get(k)
                                      for k in fields) for c in parts[1:])):
            conflicts.append(row('unlinked:' + str(len(conflicts)), ref, 'Unlinked', code, package, ''))
            continue
        _, layer, px, py, *_ = coords[ref][0]
        key = f'component:{uid}'
        targets.append(target(key, [px * 0.0254, -py * 0.0254], 0.8, str(layer)))
        rows.append(dict(row(key, ref, model, code, package, pin_text(netlist)), links=[
            dict(label=f"{n}: {net or '—'}", key='net:' + net) for n, net in sorted(netlist.items())]))
    require(rows, 'No verified placements')
    targets.sort(key=lambda t: t['key'])
    paths = defaultdict(list)
    points = [(p['x'], p['y']) for p in targets]
    nets = defaultdict(int)
    for net, layer, x1, y1, x2, y2, width, *_ in geo['lines']:
        x, y, u, v = x1*.0254, -y1*.0254, x2*.0254, -y2*.0254
        points.extend([(x, y), (u, v)])
        paths[str(layer)].append(f'<path d="M{x} {y}L{u} {v}" stroke-width="{width*.0254}"/>')
        if net:
            nets[net] += 1
            targets.append(dict(target('net:' + net, [x, y], width*.0127, str(layer)), end=[u, v]))
    for net, px, py, drill, diameter, *_ in geo['vias']:
        x, y = px*.0254, -py*.0254
        points.append((x, y))
        paths['Vias'].append(f'<circle cx="{x}" cy="{y}" r="{diameter*.0127}" stroke-width="0.09"/>')
        if net:
            nets[net] += 1
            targets.append(target('net:' + net, [x, y], diameter*.0127, 'Vias'))
    xs, ys = zip(*points)
    x, y, w, h = min(xs)-2, min(ys)-2, max(xs)-min(xs)+4, max(ys)-min(ys)+4
    layers = []
    for i, layer in enumerate([str(j) for j in copper] + ['Vias']):
        if not paths[layer] and not any(t['layer'] == layer for t in targets):
            continue
        color = ['#b64834', '#2575b0', '#377c65', '#805996'][i % 4]
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}mm" height="{h}mm" viewBox="{x} {y} {w} {h}"><g stroke="{color}" fill="none">' + ''.join(paths[layer]) + '</g></svg>'
        layers.append(dict(name=layer, svg=svg))
    for item in rows:
        for link in item['links']:
            if link['key'][4:] not in nets:
                del link['key']  # Retain the pin but never offer a non-existent geometric link.
    rows.extend(conflicts)
    rows.sort(key=lambda r: r['values'][0])
    rows.extend(row('net:'+n, n, f'{count} primitives', '', '', '') for n, count in sorted(nets.items()))
    print(f'LCEDA: {len(coords)} placements, {len(conflicts)} unresolved, {len(nets)} networks')
    return digest(raw), [drawing('board', 'PCB', layers, targets, 'XY · lines / vias / origins only · ' + status, True),
            table('SCH ↔ PCB', ['Ref / Net', 'Part', 'Code', 'Footprint', 'Pins / nets'], rows,
                  f'Netlist only · {len([t for t in targets if t["key"].startswith("component:")])}/{len(coords)} · {status}')]


def cad(source, _args):
    raw = read_local(source.parent, source)
    report = json.loads(raw)
    parts, rows = [], []
    files = set()
    require(0 < len(report['parts']) <= 256 and report['part_count'] == len(report['parts']), 'Incomplete assembly')
    # Check the native B-Rep summary against its evidence. Mesh measurements are separate.
    invalid = [name for name, part in report['parts'].items() if part['is_valid'] is False]
    require(all(isinstance(part['is_valid'], bool) for part in report['parts'].values())
            and sorted(invalid) == sorted(report['invalid_parts'])
            and report['ok'] is (not invalid and not report['interferences']), 'Inconsistent CAD check summary')
    for entry in report['interferences']:
        a, b = entry['pair']
        volume = entry['volume_mm3']
        require(a != b and a in report['parts'] and b in report['parts'] and
                (volume is None or (math.isfinite(volume) and volume >= 0)), 'Invalid interference record')
    total = 0
    for name, part in report['parts'].items():
        # Reports can contain absolute paths from another workstation. Never follow them.
        filename = Path(part['stl'].replace('\\', '/')).name
        require(filename.lower().endswith('.stl') and filename.casefold() not in files, 'Expected distinct part STLs')
        files.add(filename.casefold())
        binary = read_local(source.parent, source.parent / 'parts' / filename)
        total += len(binary)
        require(total <= LIMIT * .72 and len(binary) >= 134 and len(binary) == 84 + struct.unpack_from('<I', binary, 80)[0] * 50, 'Invalid or oversized binary STL')
        bbox = part['bbox_mm']
        require(len(bbox['min']) == len(bbox['max']) == len(bbox['size']) == 3 and all(
            hi >= lo and math.isclose(hi - lo, d, rel_tol=0, abs_tol=0.001)
            for lo, hi, d in zip(bbox['min'], bbox['max'], bbox['size'])), 'Inconsistent reported part dimensions')
        lower, upper = [math.inf] * 3, [-math.inf] * 3
        for tri in struct.iter_unpack('<12fH', memoryview(binary)[84:]):
            require(all(map(math.isfinite, tri[:12])), 'Non-finite STL coordinate')
            for i in range(3):
                lower[i] = min(lower[i], tri[3+i], tri[6+i], tri[9+i])
                upper[i] = max(upper[i], tri[3+i], tri[6+i], tri[9+i])
        require(all(math.isclose(a, b, rel_tol=0, abs_tol=0.05) for a, b in
                zip(lower + upper, bbox['min'] + bbox['max'])), 'STL and report bounding boxes disagree')
        key = 'part:' + name
        parts.append(dict(key=key, stl=base64.b64encode(binary).decode('ascii'), bounds=[*bbox['min'], *bbox['max']]))
        pairs = [' ↔ '.join(e['pair']) + (' · check failed' if e['volume_mm3'] is None else f" · {e['volume_mm3']} mm³")
                 for e in report['interferences'] if name in e['pair']]
        rows.append(row(key, name, ' × '.join(f'{float(n):.2f}' for n in bbox['size']), str(part['is_valid']), '; '.join(pairs)))
    print(f'CAD: {len(parts)} parts')
    # The complete, unmodified STL bytes are already included in the snapshot hash.
    return digest(raw), [dict(id='model', title='Assembly', kind='assembly', parts=parts, notice='STL · mm'),
            table('Parts', ['Part', 'BBox · mm', 'Valid', 'Reported pairs'], rows, 'B-Rep report · ' + ('OK' if report['ok'] else 'Check'))]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=['kicad', 'lceda', 'cad'])
    parser.add_argument('source', type=Path)
    parser.add_argument('--cli', help='Trusted kicad-cli executable')
    parser.add_argument('--board', help='PCB under the schematic directory')
    parser.add_argument('-o', '--out', type=Path, required=True)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    require(args.out.suffix == '.pi-review' and not args.out.is_symlink() and args.out.resolve() != source, 'Choose a separate .pi-review output')
    inputs, views = {'lceda': lceda, 'cad': cad, 'kicad': kicad}[args.kind](source, args)
    header = {'format': 'pi-review/1', 'inputs': inputs, 'views': [v['id'] for v in views]}
    data = (json.dumps(header) + '\n' + json.dumps(views, ensure_ascii=False, separators=(',', ':'), allow_nan=False)).encode()
    require(len(data) <= LIMIT, 'Review exceeds 192 MiB')
    with tempfile.NamedTemporaryFile(dir=args.out.parent, delete=False) as temp:
        temp.write(data)
    try:
        os.replace(temp.name, args.out)
    finally:
        Path(temp.name).unlink(missing_ok=True)
    print(f'{len(data)} bytes · SHA-256 {hashlib.sha256(data).hexdigest()}')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, IndexError, subprocess.SubprocessError, ET.ParseError) as exc:
        raise SystemExit(f'Cannot export review: {exc}') from None
