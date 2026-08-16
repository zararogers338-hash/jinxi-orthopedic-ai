# Security

## Reporting

Report suspected vulnerabilities privately to the repository maintainers. Do not attach real API keys, patient-identifying material, or production DICOM studies.

## Credential handling

Jinxi stores user-configured provider settings in the local SQLite database. Release archives and installers intentionally contain no API key. Rotate a key immediately if it is exposed in a log, screenshot, issue, or commit.

## Clinical boundary

Every result remains subject to human review. Jinxi is a research workbench and its output is not a substitute for a clinician's judgment.
