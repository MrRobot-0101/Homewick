"""Checks that every council in the helper can be loaded. Asks no council anything and needs no network.

The release check runs this in the finished image. A council's file can need a package that is on nobody's list;
its bin days would then fail in every household, and only there.

  /opt/council-bins/bin/python -B server/council-helper/check.py
"""
import importlib
import pkgutil
import sys

from uk_bin_collection.uk_bin_collection import councils

names = sorted(m.name for m in pkgutil.iter_modules(councils.__path__))
failed = []
for name in names:
    try:
        importlib.import_module(f"{councils.__name__}.{name}")
    except Exception as e:
        failed.append(f"{name}: {type(e).__name__}: {e}")

if failed or not names:
    sys.exit("These councils cannot be loaded:\n" + "\n".join(failed or ["(none were found)"]))
print(f"All {len(names)} councils can be loaded.")
