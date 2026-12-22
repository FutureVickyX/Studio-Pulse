-- Studio Pulse local database, schema version 3: AI tools (docs/ai-tools-plan.md, M1).
-- Every existing row and every user edit survives: the applications table is rebuilt with the
-- same columns and values, so its category CHECK can accept the new 'ai' category, plus one
-- bookkeeping column. tracking_events, meta and preferences are untouched.
--
-- matchers_customised: 1 when the row's matchers differ from the defaults version-2 builds
-- seeded for its built-in id (and for every custom application), else 0. The app sets it right
-- after this migration, in the same transaction, from the frozen list in
-- 0003_v2_default_matchers.json; save and reset keep it current. A later release uses it to
-- refresh only the matchers nobody has edited.
--
-- SQLite cannot change a CHECK constraint in place: create, copy, drop, rename. Nothing
-- references applications (tracking_events keeps application_id without a foreign key so
-- history survives deletion), and the table has no index, trigger or view of its own.

CREATE TABLE applications_v3 (
    id                  TEXT PRIMARY KEY NOT NULL
                        CHECK (length(id) BETWEEN 2 AND 64 AND id NOT GLOB '*[^a-z0-9-]*'),
    display_name        TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
    category            TEXT NOT NULL
                        CHECK (category IN ('design','motion','video','3d','photo','audio','publishing','code','ai','other')),
    matchers_json       TEXT NOT NULL CHECK (json_valid(matchers_json) AND json_type(matchers_json) = 'array'),
    enabled             INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    include_in_reports  INTEGER NOT NULL CHECK (include_in_reports IN (0, 1)),
    built_in            INTEGER NOT NULL CHECK (built_in IN (0, 1)),
    sort_order          INTEGER NOT NULL DEFAULT 0,
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL,
    matchers_customised INTEGER NOT NULL DEFAULT 0 CHECK (matchers_customised IN (0, 1))
) STRICT;

INSERT INTO applications_v3 (
    id, display_name, category, matchers_json, enabled, include_in_reports, built_in,
    sort_order, created_at_ms, updated_at_ms, matchers_customised)
SELECT
    id, display_name, category, matchers_json, enabled, include_in_reports, built_in,
    sort_order, created_at_ms, updated_at_ms, 0
FROM applications;

DROP TABLE applications;

ALTER TABLE applications_v3 RENAME TO applications;
