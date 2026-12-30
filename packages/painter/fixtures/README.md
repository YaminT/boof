# Painter reference fixtures

`shop-v2.json` is a synthetic, analyzer-independent v2 representation of the five-package shop case documented by the MIT-licensed `painter-check` prototype at revision `a70a821c8014e02d1cd67d725e0ad588ef4d9c06`. Its edge and node expectations are derived from the prototype's checked-in sample and eight tests; no prototype source code is copied into this fixture.

`boof-task-diff.json` records only the minimal reviewed dispatch facts for the clean Boof revision `86dba9a4b2d252b0f97f52714b56499841994377`. It is independent acceptance input and is never imported by analyzer code.

`directory-envelope-v2.json` freezes the portable version 2 outer envelope and three-click journey expectations. Fixture data has no local root, credentials, source excerpts, or run timestamps.

`boof-local-declarations.json` freezes the F13 package-declaration and three service-import expectations from `docs/painter/expectations.json`; it is source acceptance data and is not analyzer input.
