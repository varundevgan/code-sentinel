# Formatting and Fix all for Python. Open this in the Extension Development Host
# (F5, "Try formatting and Fix all"), then run Code Sentinel: Format Document.
#
# That command uses Ruff, not Prettier. Prettier has no official Python parser.
# There is no ruff.toml here, so the built-in settings apply (line length 100).
# examples/with-ruff/ is the case where a project Ruff config is used.
#
# Code Sentinel: Fix all problems in file removes the unused import. That Ruff
# fix is safe. One undo puts the import back. A fix Ruff marks unsafe, such as
# replacing == None, stays on the lightbulb.

import os


def demo(name):
    return name+1
