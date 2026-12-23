"""Tests of security.py - `python3 -m unittest -v test_security` in this directory. No trivy, no network."""
import unittest

import security
from security import (
    Finding,
    align,
    find_patches,
    findings_table,
    lowest_modules,
    raised_table,
    read_patches,
    smallest_fix,
    updated_patches_file,
)


def module(libraries, depends_on=()):
    return {"artifact": "x", "dependsOn": list(depends_on), "libraries": dict(libraries)}


def scanner(*known):
    """A scan that knows: library, first version with a fix per major version."""

    def scan(modules):
        found = []
        for library, cve, fixed in known:
            for version in {m["libraries"][library] for m in modules.values() if library in m["libraries"]}:
                key = security.version_key(version)
                same = [f for f in fixed if security.version_key(f)[0] == key[0]]
                if not same or key < security.version_key(same[0]):
                    found.append(Finding(library, version, fixed, cve, "HIGH"))
        return found

    return scan


class Versions(unittest.TestCase):
    def test_takes_the_smallest_newer_version_of_the_same_major(self):
        self.assertEqual(smallest_fix("4.1.60.Final", ("4.2.17.Final", "4.1.137.Final")), "4.1.137.Final")
        self.assertEqual(smallest_fix("4.2.15.Final", ("4.2.16.Final", "4.1.136.Final")), "4.2.16.Final")
        self.assertEqual(smallest_fix("2.22.1", ("2.18.11", "2.21.7", "2.22.3")), "2.22.3")

    def test_compares_numbers_and_not_texts(self):
        self.assertEqual(smallest_fix("2.9.0", ("2.10.1",)), "2.10.1")
        self.assertIsNone(smallest_fix("2.10.0", ("2.9.5",)))
        self.assertIsNone(smallest_fix("1.5.0", ("1.5",)))

    def test_leaves_a_major_version_to_a_person(self):
        self.assertIsNone(smallest_fix("2.12.4", ("3.0.14",)))

    def test_ignores_versions_that_are_not_released(self):
        self.assertIsNone(smallest_fix("5.4.3", ("5.5-beta2",)))
        self.assertIsNone(smallest_fix("4.1.0", ("4.2.0.RC3", "4.2.0-M1")))
        self.assertEqual(smallest_fix("33.0.0-android", ("33.7.2-android",)), "33.7.2-android")

    def test_nothing_without_a_fix(self):
        self.assertIsNone(smallest_fix("1.0", ()))


class Patches(unittest.TestCase):
    def test_raises_a_library_only_where_it_comes_in(self):
        modules = {
            "engine": module({"a:x": "1.0.0"}),
            "worker": module({"a:x": "1.0.0"}, ["engine"]),
            "gateway": module({"a:x": "1.0.0"}, ["worker"]),
            "helper": module({"a:x": "1.0.0"}),
        }
        self.assertEqual(lowest_modules(modules, "a:x", "1.0.0"), ["engine", "helper"])
        patches = find_patches(modules, scanner(("a:x", "CVE-1", ("1.0.5",))))
        self.assertEqual(patches, {("engine", "a:x"): ("1.0.5", ["CVE-1"]), ("helper", "a:x"): ("1.0.5", ["CVE-1"])})

    def test_another_version_in_a_dependent_module_is_raised_there(self):
        modules = {
            "engine": module({"a:x": "4.1.1"}),
            "worker": module({"a:x": "4.2.1"}, ["engine"]),
        }
        patches = find_patches(modules, scanner(("a:x", "CVE-1", ("4.2.9",))))
        self.assertEqual({key: version for key, (version, _) in patches.items()},
                         {("engine", "a:x"): "4.2.9", ("worker", "a:x"): "4.2.9"})

    def test_raises_the_libraries_released_together(self):
        modules = {"engine": module({"n:codec": "4.1.1", "n:handler": "4.1.1", "n:native": "2.0.1", "o:y": "4.1.1"})}
        patches = find_patches(modules, scanner(("n:codec", "CVE-1", ("4.1.9",))))
        self.assertEqual(patches, {("engine", "n:codec"): ("4.1.9", ["CVE-1"]), ("engine", "n:handler"): ("4.1.9", [])})

    def test_takes_the_highest_of_several_fixes(self):
        modules = {"engine": module({"a:x": "1.0.0"})}
        scan = scanner(("a:x", "CVE-1", ("1.0.5",)), ("a:x", "CVE-2", ("1.0.7",)), ("a:x", "CVE-3", ("1.0.6",)))
        self.assertEqual(find_patches(modules, scan), {("engine", "a:x"): ("1.0.7", ["CVE-1", "CVE-2", "CVE-3"])})

    def test_scans_the_raised_version_again(self):
        def scan(modules):
            version = modules["engine"]["libraries"]["a:x"]
            fixes = {"1.0.0": ("CVE-1", "1.1.0"), "1.1.0": ("CVE-2", "1.1.1")}
            return [Finding("a:x", version, (fixes[version][1],), fixes[version][0], "HIGH")] if version in fixes else []

        patches = find_patches({"engine": module({"a:x": "1.0.0"})}, scan)
        self.assertEqual(patches, {("engine", "a:x"): ("1.1.1", ["CVE-1", "CVE-2"])})

    def test_nothing_to_patch(self):
        self.assertEqual(find_patches({"engine": module({"a:x": "1.0.0"})}, scanner()), {})


class Align(unittest.TestCase):
    PATCHES = [("engine", "n:codec", "4.1.137"), ("engine", "n:http", "4.1.137"), ("engine", "o:y", "1.0")]

    def test_raises_what_stays_behind_in_a_dependent_module(self):
        # n:codec came to worker only by our patch in engine - the rest is raised by another library
        modules = {
            "engine": module({"n:codec": "4.1.137", "n:http": "4.1.137", "o:y": "1.0"}),
            "worker": module({"n:codec": "4.1.137", "n:http": "4.2.18", "o:y": "1.0"}, ["engine"]),
            "gateway": module({"n:codec": "4.1.137", "n:http": "4.2.18", "o:y": "1.0"}, ["worker"]),
        }
        self.assertEqual(align(modules, self.PATCHES), {("worker", "n:codec"): ("4.2.18", [])})
        self.assertEqual(modules["gateway"]["libraries"]["n:codec"], "4.2.18")

    def test_leaves_modules_alone_that_do_not_get_the_patch(self):
        modules = {
            "engine": module({"n:codec": "4.1.137", "n:http": "4.1.137"}),
            "other": module({"n:codec": "4.1.1", "n:http": "4.2.18"}),
        }
        self.assertEqual(align(modules, self.PATCHES), {})


class PatchesFile(unittest.TestCase):
    TEXT = "# header\nengine  a:x:1.0.5  # CVE-1\nhelper  b:y:2.0.0  # by hand\n"

    def test_replaces_a_line_and_adds_the_new_ones(self):
        text = updated_patches_file(
            self.TEXT,
            {
                ("engine", "a:x"): ("1.0.7", ["CVE-9"]),
                ("helper", "b:y"): ("2.0.1", []),
                ("api", "c:z"): ("3.0.1", []),
                ("engine", "a:w"): ("1.0.7", []),
            },
        )
        self.assertEqual(
            [" ".join(line.split()) for line in text.splitlines()],
            [
                "# header",
                "engine a:x:1.0.7 # CVE-1, CVE-9",
                "engine a:w:1.0.7 # together with its group",
                "helper b:y:2.0.1 # by hand",
                "api c:z:3.0.1 # together with its group",
            ],
        )

    def test_reads_the_lines(self):
        self.assertEqual(read_patches(self.TEXT), [("engine", "a:x", "1.0.5"), ("helper", "b:y", "2.0.0")])

    def test_keeps_the_file_without_patches(self):
        self.assertEqual(updated_patches_file(self.TEXT, {}), self.TEXT)


class Report(unittest.TestCase):
    def test_shows_what_changed_the_fixes_first(self):
        before = {"engine": module({"a:a": "1", "a:x": "1.0.0", "b:y": "2"})}
        after = {"engine": module({"a:a": "2", "a:x": "1.0.5", "b:y": "2", "c:z": "3"})}
        rows = raised_table(before, after, scanner(("a:x", "CVE-1", ("1.0.5",)))).splitlines()[2:]
        self.assertEqual(
            rows,
            [
                "| `a:x` | 1.0.0 | 1.0.5 | engine | [CVE-1](https://nvd.nist.gov/vuln/detail/CVE-1) HIGH |",
                "| `a:a` | 1 | 2 | engine |  |",
                "| `c:z` | - | 3 | engine |  |",
            ],
        )

    def test_shows_the_module_that_brings_a_library_in(self):
        modules = {
            "engine": module({"a:x": "1.0.0"}),
            "worker": module({"a:x": "1.0.0"}, ["engine"]),
            "helper": module({"b:y": "2"}),
        }
        findings = [Finding("a:x", "1.0.0", ("1.0.5",), "CVE-1", "HIGH"), Finding("b:y", "2", (), "CVE-2", "CRITICAL")]
        self.assertEqual(
            findings_table(findings, modules).splitlines()[2:],
            [
                "| `b:y` | 2 | - | helper | [CVE-2](https://nvd.nist.gov/vuln/detail/CVE-2) CRITICAL |",
                "| `a:x` | 1.0.0 | 1.0.5 | engine | [CVE-1](https://nvd.nist.gov/vuln/detail/CVE-1) HIGH |",
            ],
        )


if __name__ == "__main__":
    unittest.main()
