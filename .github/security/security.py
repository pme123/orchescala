#!/usr/bin/env python3
"""Finds libraries with a known vulnerability and raises them to the smallest version with a fix.

Used by .github/workflows/security.yml, runs locally as well (needs trivy, for `release` also cs):

    sbt securityLibraries                          # target/security/<module>.json
    python3 .github/security/security.py patch     # project/security-patches.txt - repeat both until it is stable
    python3 .github/security/security.py check     # exit code 1 if something with a fix is left
    python3 .github/security/security.py release   # the libraries of the latest release
    python3 .github/security/security.py base-image  # baseImageVersion in project/Dependencies.scala

A fix that only exists in another major version is reported, but not applied - it usually needs a change
of the code. Add the line to project/security-patches.txt by hand, if it works without one.

Only CRITICAL and HIGH, only the runtime libraries of the published JVM modules (no tests, no npm).
To accept a vulnerability, add its id to `.trivyignore` in the root of the repository.
Plain Python 3, no packages.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

LIBRARIES_DIR = Path("target/security")
PATCHES_FILE = Path("project/security-patches.txt")
ORG = "io.github.pme123"
DEPENDENCIES_FILE = Path("project/Dependencies.scala")
BASE_IMAGE = "pme123/orchescala-base-image"  # on ghcr.io
# fixes of a raised version can be vulnerable themselves - scan again, but not forever
MAX_ROUNDS = 5


@dataclass(frozen=True)
class Finding:
    library: str  # org:name
    installed: str
    fixed: tuple  # all versions with a fix, one per maintained line
    cve: str
    severity: str


# --- versions ---------------------------------------------------------------------------------


def version_key(version):
    """4.1.60.Final -> (4, 1, 60); only the leading numbers count."""
    numbers = re.match(r"\d+(\.\d+)*", version)
    if not numbers:
        return ()
    key = [int(n) for n in numbers.group().split(".")]
    while key and key[-1] == 0:
        key.pop()
    return tuple(key)


def is_stable(version):
    return not re.search(r"(?i)[.-](alpha|beta|rc|cr|ea|pre|snapshot|m(?=\d))", version)


def flavor(version):
    """33.7.2-jre -> -jre, 4.1.60.Final -> .Final"""
    return re.sub(r"^\d+(\.\d+)*", "", version)


def smallest_fix(installed, fixed):
    """The smallest stable version with the fix that is newer and of the same major version, or None.

    Of the same flavor, if there is one: guava has each version as -jre and as -android.
    """
    current = version_key(installed)
    if not current:  # not a version we can compare, e.g. r938
        return None
    newer = [v for v in fixed if is_stable(v) and version_key(v) > current and version_key(v)[0] == current[0]]
    same_flavor = [v for v in newer if flavor(v) == flavor(installed)]
    return min(same_flavor or newer, key=version_key, default=None)


# --- modules ----------------------------------------------------------------------------------


def read_modules(directory=LIBRARIES_DIR):
    """{module: {artifact, dependsOn, libraries: {org:name: version}}} of the JVM modules."""
    modules = {}
    for path in sorted(directory.glob("*.json")):
        data = json.loads(path.read_text())
        if data["platform"] == "jvm":
            modules[data["module"]] = {
                "artifact": data["artifact"],
                "dependsOn": data["dependsOn"],
                "libraries": as_libraries(data["libraries"]),
            }
    if not modules:
        sys.exit(f"No modules in {directory} - run `sbt securityLibraries` first.")
    return modules


def as_libraries(coordinates):
    return dict(c.rsplit(":", 1) for c in coordinates)


def ancestors(modules, module):
    """All modules the module depends on, also indirectly."""
    result, todo = set(), list(modules[module]["dependsOn"])
    while todo:
        current = todo.pop()
        if current in modules and current not in result:
            result.add(current)
            todo += modules[current]["dependsOn"]
    return result


def lowest_modules(modules, library, version, within=None):
    """The modules that bring the library in - the ones depending on them get it from there."""
    having = {
        m for m, d in modules.items() if d["libraries"].get(library) == version and (within is None or m in within)
    }
    return sorted(m for m in having if not ancestors(modules, m) & having)


# --- scan -------------------------------------------------------------------------------------


def scan(modules):
    """The findings of all modules. Trivy gets the coordinates, so no jar has to be downloaded."""
    libraries = sorted({lib for m in modules.values() for lib in m["libraries"].items()})
    components = []
    for library, version in libraries:
        org, name = library.split(":")
        purl = f"pkg:maven/{org}/{name}@{version}"
        components.append(
            {"type": "library", "group": org, "name": name, "version": version, "purl": purl, "bom-ref": purl}
        )
    bom = {"bomFormat": "CycloneDX", "specVersion": "1.5", "version": 1, "components": components}
    with tempfile.TemporaryDirectory() as tmp:
        bom_file = Path(tmp) / "bom.json"
        bom_file.write_text(json.dumps(bom))
        out = run("trivy", "sbom", "--quiet", "--scanners", "vuln", "--severity", "CRITICAL,HIGH",
                  "--format", "json", "--list-all-pkgs", str(bom_file))
    report = json.loads(out)
    # an empty result must mean "nothing found", never "nothing understood"
    seen = sum(len(r.get("Packages") or []) for r in report.get("Results") or [])
    if seen != len(libraries):
        sys.exit(f"Trivy read {seen} of {len(libraries)} libraries - the scan is not complete.")
    return [
        Finding(
            library=v["PkgName"],
            installed=v["InstalledVersion"],
            fixed=tuple(f.strip() for f in v.get("FixedVersion", "").split(",") if f.strip()),
            cve=v["VulnerabilityID"],
            severity=v["Severity"],
        )
        for r in report.get("Results") or []
        for v in r.get("Vulnerabilities") or []
    ]


def run(*command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"{' '.join(command[:2])} failed:\n{result.stderr.strip()}")
    return result.stdout


# --- patch ------------------------------------------------------------------------------------


def read_patches(text):
    """[(module, org:name, version)] of the patches file."""
    lines = (line.split("#")[0].split() for line in text.splitlines())
    return [(content[0], *content[1].rsplit(":", 1)) for content in lines if len(content) == 2]


def align(modules, current):
    """Raises patched libraries that stayed behind the others released with them.

    Example: engine has netty 4.1 and we raise netty-codec there. Another library brings netty 4.2 to
    worker, without a netty-codec (4.2 has its classes in other jars) - so ours stays at 4.1, next to the
    rest at 4.2, and the same classes are there twice.

    Returns the patches as find_patches. The modules are changed in place as well.
    """
    families = {}
    for module, library, version in current:
        families.setdefault((module, library.split(":")[0], version_key(version)[:2]), set()).add(library)
    behind = {}  # {(library, installed, version): modules}
    for (module, _, _), family in families.items():
        for m, data in modules.items():
            if m != module and module not in ancestors(modules, m):
                continue
            versions = {lib: v for lib, v in data["libraries"].items() if lib in family}
            highest = max(versions.values(), key=version_key, default=None)
            for library, installed in versions.items():
                if version_key(installed) < version_key(highest):
                    behind.setdefault((library, installed, highest), set()).add(m)
    patches = {}
    for (library, installed, version), having in behind.items():
        for module in lowest_modules(modules, library, installed, having):
            add_patch(patches, module, library, version)
    for (library, _, version), having in behind.items():
        for m in having:
            libraries = modules[m]["libraries"]
            libraries[library] = max(libraries[library], version, key=version_key)
    return patches


def find_patches(modules, scan=scan):
    """{(module, org:name): (version, the ids of the vulnerabilities it fixes)}.

    The modules are changed in place: they have the raised versions afterwards.
    """
    patches = {}
    for _ in range(MAX_ROUNDS):
        targets = {}  # {(library, installed): (version, ids)}
        for f in scan(modules):
            fix = smallest_fix(f.installed, f.fixed)
            if fix:
                version, ids = targets.get((f.library, f.installed), (fix, []))
                targets[(f.library, f.installed)] = (max(version, fix, key=version_key), ids + [f.cve])
        if not targets:
            break
        for (library, installed), (version, ids) in with_family(modules, targets).items():
            for module in lowest_modules(modules, library, installed):
                add_patch(patches, module, library, version, ids)
            for data in modules.values():
                if data["libraries"].get(library) == installed:
                    data["libraries"][library] = version
    return patches


def add_patch(patches, module, library, version, ids=()):
    known, known_ids = patches.get((module, library), (version, []))
    patches[(module, library)] = (max(known, version, key=version_key), sorted({*known_ids, *ids}))


def with_family(modules, targets):
    """Libraries released together stay together: netty-codec without its netty-handler breaks at runtime.

    Together means: the same organization with the same version, in a module with the raised library.
    """
    result = dict(targets)
    for (library, installed), (version, _) in targets.items():
        org = library.split(":")[0]
        for data in modules.values():
            if data["libraries"].get(library) != installed:
                continue
            for other, other_version in data["libraries"].items():
                if other.split(":")[0] == org and other_version == installed:
                    current, ids = result.get((other, installed), (version, []))
                    result[(other, installed)] = (max(current, version, key=version_key), ids)
    return result


def updated_patches_file(text, patches):
    """The file with the new versions - the comments and the lines we do not touch stay as they are."""
    open_patches = dict(patches)
    lines, last_line = [], {}
    for line in text.splitlines():
        content, _, reason = (part.strip() for part in line.partition("#"))
        if content:
            module, coordinate = content.split()
            library = coordinate.rsplit(":", 1)[0]
            if (module, library) in open_patches:
                version, ids = open_patches.pop((module, library))
                known = [i for i in re.split(r",\s*", reason) if re.fullmatch(r"(CVE|GHSA)-[\w-]+", i)]
                line = patch_line(module, library, version, sorted({*known, *ids}), reason)
            last_line[module] = len(lines)
        lines.append(line)
    # behind the other lines of the module, a new module at the end
    added = {}
    for (module, library), (version, ids) in sorted(open_patches.items()):
        added.setdefault(module, []).append(patch_line(module, library, version, ids))
    for module in sorted(added, key=lambda m: last_line.get(m, -1), reverse=True):
        if module in last_line:
            lines[last_line[module] + 1:last_line[module] + 1] = added.pop(module)
    lines += [line for module in sorted(added) for line in added[module]]
    return "\n".join(lines) + "\n"


def patch_line(module, library, version, ids, reason=""):
    return f"{module:<16} {library}:{version}  # {', '.join(ids) or reason or 'together with its group'}"


# --- base image -------------------------------------------------------------------------------


def raised_base_image(text, tags, digest):
    """(the text of Dependencies.scala with the newest version, that version) - None if it has it already.

    The version has its digest: `1.0.1@sha256:...` - `digest` gets it for a tag.

    Only of the same major version: another one is left to a person, as with the libraries.
    """
    setting = re.search(r'(?m)^\s*val baseImageVersion\s*=\s*"([^"]+)"', text)
    if not setting:
        sys.exit(f"No baseImageVersion in {DEPENDENCIES_FILE}.")
    current = [int(n) for n in setting.group(1).split("@")[0].split(".")]
    versions = [[int(n) for n in t.split(".")] for t in tags if re.fullmatch(r"\d+\.\d+\.\d+", t)]
    newer = [v for v in versions if v > current and v[0] == current[0]]
    if not newer:
        return text, None
    tag = ".".join(map(str, max(newer)))
    version = f"{tag}@{digest(tag)}"
    return text[:setting.start(1)] + version + text[setting.end(1):], version


def registry(url, accept="application/json"):
    """(the body, the headers) of an answer of the registry of the base image"""

    def get(url, headers):
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as response:
            return response.read(), response.headers

    token = json.loads(get(f"https://ghcr.io/token?scope=repository:{BASE_IMAGE}:pull", {})[0])["token"]
    return get(url, {"Authorization": f"Bearer {token}", "Accept": accept})


def base_image_digest(tag):
    """The digest of the manifest - computed, not taken from a header."""
    accept = ", ".join((
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    ))
    body, _ = registry(f"https://ghcr.io/v2/{BASE_IMAGE}/manifests/{tag}", accept)
    return "sha256:" + hashlib.sha256(body).hexdigest()


def base_image_tags():
    """The versions in the registry - a Git tag can be there without its image."""
    tags, url = [], f"https://ghcr.io/v2/{BASE_IMAGE}/tags/list?n=1000"
    while url:
        body, headers = registry(url)
        tags += json.loads(body)["tags"] or []
        following = re.search(r'<([^>]+)>;\s*rel="?next', headers.get("Link") or "")
        url = following and urllib.parse.urljoin(url, following.group(1))
    if not tags:
        sys.exit(f"No versions of {BASE_IMAGE} found.")
    return tags


def base_image(_):
    text, version = raised_base_image(DEPENDENCIES_FILE.read_text(), base_image_tags(), base_image_digest)
    if version:
        DEPENDENCIES_FILE.write_text(text)
        print(version)


# --- report -----------------------------------------------------------------------------------


def raised_table(before, after, scan=scan):
    """What changes for the users of the modules - also the libraries a raised one brings with it."""
    findings = {}
    for f in scan(before):
        findings.setdefault((f.library, f.installed), []).append(f)
    raised = {}  # {(library, from, to): modules}
    for module, data in after.items():
        old = before.get(module, {"libraries": {}})["libraries"]
        for library, version in data["libraries"].items():
            if old.get(library) != version:
                raised.setdefault((library, old.get(library, "-"), version), []).append(module)

    def fixes(library, installed):
        return sorted(findings.get((library, installed), []), key=lambda f: (f.severity, f.cve))

    rows = ["| Library | From | To | Modules | Fixes |", "|---|---|---|---|---|"]
    for (library, old, new), modules in sorted(raised.items(), key=lambda r: (not fixes(*r[0][:2]), r[0])):
        ids = "<br>".join(f"{link(f.cve)} {f.severity}" for f in fixes(library, old))
        rows.append(f"| `{library}` | {old} | {new} | {', '.join(sorted(modules))} | {ids} |")
    return "\n".join(rows)


def findings_table(findings, modules):
    """With the modules that bring the library in: some never run in production, e.g. helper."""
    rows = ["| Library | Version | Fixed in | Modules | Vulnerability |", "|---|---|---|---|---|"]
    for f in sorted(findings, key=lambda f: (f.severity, f.library, f.cve)):
        having = ", ".join(lowest_modules(modules, f.library, f.installed))
        rows.append(
            f"| `{f.library}` | {f.installed} | {', '.join(f.fixed) or '-'} | {having} | {link(f.cve)} {f.severity} |"
        )
    return "\n".join(rows)


def link(vulnerability):
    if vulnerability.startswith("CVE-"):
        return f"[{vulnerability}](https://nvd.nist.gov/vuln/detail/{vulnerability})"
    if vulnerability.startswith("GHSA-"):
        return f"[{vulnerability}](https://github.com/advisories/{vulnerability})"
    return vulnerability


# --- commands ---------------------------------------------------------------------------------


def with_and_without_fix(findings):
    """(the findings that can be fixed automatically, all the others)."""
    fixable = [f for f in findings if smallest_fix(f.installed, f.fixed)]
    return fixable, [f for f in findings if f not in fixable]


def patch(_):
    modules, text = read_modules(), PATCHES_FILE.read_text()
    patches = align(modules, read_patches(text))
    for (module, library), (version, ids) in find_patches(modules).items():
        add_patch(patches, module, library, version, ids)
    if patches:
        PATCHES_FILE.write_text(updated_patches_file(text, patches))
    print(f"{len(patches)} lines new or changed in {PATCHES_FILE}.")


def raised(args):
    print(raised_table(read_modules(Path(args.before)), read_modules()))


def print_findings(fixable, others, modules):
    if fixable:
        print(f"### Fix available\n\n{findings_table(fixable, modules)}\n")
    if others:
        print(f"### By hand: no fix in the same major version\n\n{findings_table(others, modules)}\n")
    if not fixable and not others:
        print("No CRITICAL/HIGH findings.")


def check(_):
    modules = read_modules()
    fixable, others = with_and_without_fix(scan(modules))
    print_findings(fixable, others, modules)
    if fixable:
        sys.exit(1)


def release(args):
    version = args.version or latest_release()

    def resolve(artifact):
        dependency = f"{ORG}:{artifact}_3:{version}"
        result = subprocess.run(["cs", "resolve", dependency], capture_output=True, text=True)
        if result.returncode != 0:
            # a module that is newer than the release - everything else is a problem of the scan
            if f"{artifact}_3/{version}" in result.stderr and "not found" in result.stderr:
                return None
            sys.exit(f"{dependency} could not be resolved:\n{result.stderr.strip()}")
        return resolved_libraries(result.stdout)

    current = read_modules()
    artifacts = sorted(m["artifact"] for m in current.values())
    with ThreadPoolExecutor(8) as pool:
        resolved = dict(zip(artifacts, pool.map(resolve, artifacts)))
    # the modules depend on each other as today - only to name the one that brings a library in
    modules = {
        name: {**m, "libraries": resolved[m["artifact"]]} for name, m in current.items() if resolved[m["artifact"]]
    }
    if not modules:
        sys.exit(f"No module of release {version} found.")
    fixable, others = with_and_without_fix(scan(modules))
    print(f"## Release {version}\n")
    print(f"{len(fixable)} CRITICAL/HIGH findings with a fix, {len(others)} to solve by hand.")
    print("Each module on its own - in an application the highest version of a library wins.\n")
    print_findings(fixable, others, modules)


def resolved_libraries(text):
    """The output of `cs resolve`: org:name:version:configuration - without our own modules."""
    coordinates = [line.rsplit(":", 1)[0] for line in text.split()]
    return as_libraries(c for c in coordinates if not c.startswith(f"{ORG}:"))


def latest_release():
    tags = re.findall(r"refs/tags/v(\d+\.\d+\.\d+)$", run("git", "ls-remote", "--tags", "origin"), re.M)
    if not tags:
        sys.exit("No release tag (v1.2.3) found.")
    return max(tags, key=version_key)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(required=True)
    command = commands.add_parser("patch", help="raises the vulnerable libraries in " + str(PATCHES_FILE))
    command.set_defaults(run=patch)
    command = commands.add_parser("raised", help="reports the libraries that changed")
    command.add_argument("before", help="a copy of target/security from before")
    command.set_defaults(run=raised)
    command = commands.add_parser("check", help="reports the findings, fails if there is a fix for one")
    command.set_defaults(run=check)
    command = commands.add_parser("release", help="reports the findings of a release")
    command.add_argument("version", nargs="?", help="default: the latest release tag")
    command.set_defaults(run=release)
    command = commands.add_parser("base-image", help="raises the base image, prints the new version if there is one")
    command.set_defaults(run=base_image)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
