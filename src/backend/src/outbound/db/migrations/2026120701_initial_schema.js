// Початкова схема даних (§2.7: рис. 2.6, табл. 2.29–2.31): 14 ENUM-типів, 26 таблиць,
// CHECK, зовнішні ключі з ON DELETE, індекси, зокрема часткові. DDL без даних запиту —
// статичний SQL, параметри не потрібні.
import { sql } from 'kysely';

/** @param {import('kysely').Kysely<any>} db */
export async function up(db) {
  await sql`
    CREATE EXTENSION IF NOT EXISTS citext;

    -- ---------- ENUM-типи (табл. 2.29) ----------
    CREATE TYPE course_role AS ENUM ('owner', 'co_instructor', 'student');
    CREATE TYPE control_event_type AS ENUM ('current', 'module', 'credit', 'exam');
    CREATE TYPE question_type AS ENUM ('single', 'multi');
    CREATE TYPE question_status AS ENUM ('draft', 'approved', 'rejected', 'retired');
    CREATE TYPE question_source AS ENUM ('lecture', 'source_test', 'manual');
    CREATE TYPE attempt_mode AS ENUM ('daily_plan', 'practice', 'mock_test');
    CREATE TYPE attempt_status AS ENUM ('in_progress', 'finished', 'expired');
    CREATE TYPE attempt_event_type AS ENUM ('app_background', 'app_foreground', 'screenshot', 'screen_recording');
    CREATE TYPE generation_job_type AS ENUM ('lecture_test', 'mock_questions');
    CREATE TYPE generation_job_status AS ENUM ('queued', 'processing', 'done', 'failed', 'dead');
    CREATE TYPE question_report_reason AS ENUM ('wrong_answer', 'ambiguous', 'other');
    CREATE TYPE question_report_status AS ENUM ('open', 'resolved', 'rejected');
    CREATE TYPE audit_action AS ENUM ('create', 'update', 'approve', 'reject', 'delete', 'upload',
      'publish', 'role_change', 'revoke', 'confirm', 'password_reset', 'token_reuse', 'retire',
      'archive', 'unarchive', 'transfer_ownership', 'leave', 'import', 'copy');
    CREATE TYPE audit_entity AS ENUM ('course', 'member', 'invite_code', 'topic', 'control_event',
      'lecture_material', 'source_test', 'question', 'mock_test', 'mastery', 'user', 'question_report');

    -- ---------- identity ----------
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email citext NOT NULL CONSTRAINT users_email_key UNIQUE CHECK (char_length(email) <= 254),
      email_verified_at timestamptz,
      display_name varchar(64) NOT NULL,
      password_hash varchar(255) NOT NULL,
      terms_version varchar(16) NOT NULL,
      terms_accepted_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE email_verification_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      token_hash bytea NOT NULL CONSTRAINT email_verification_tokens_token_hash_key UNIQUE
        CHECK (octet_length(token_hash) = 32),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE password_reset_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      token_hash bytea NOT NULL CONSTRAINT password_reset_tokens_token_hash_key UNIQUE
        CHECK (octet_length(token_hash) = 32),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE refresh_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      family_id uuid NOT NULL,
      token_hash bytea NOT NULL CONSTRAINT refresh_tokens_token_hash_key UNIQUE
        CHECK (octet_length(token_hash) = 32),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      replaced_by uuid REFERENCES refresh_tokens ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX refresh_tokens_family_active_idx ON refresh_tokens (family_id) WHERE revoked_at IS NULL;

    -- ---------- courses ----------
    CREATE TABLE courses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title varchar(200) NOT NULL,
      created_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    );

    CREATE TABLE course_members (
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      user_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      role course_role NOT NULL,
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (course_id, user_id)
    );
    CREATE INDEX course_members_user_idx ON course_members (user_id);
    CREATE UNIQUE INDEX course_members_owner_key ON course_members (course_id) WHERE role = 'owner';

    CREATE TABLE invite_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      code char(8) NOT NULL CONSTRAINT invite_codes_code_key UNIQUE CHECK (code ~ '^[A-HJ-NP-Z2-9]{8}$'),
      role course_role NOT NULL CHECK (role <> 'owner'),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
      revoked_at timestamptz,
      used_at timestamptz,
      used_by uuid REFERENCES users ON DELETE RESTRICT,
      created_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT invite_codes_co_instructor_ttl_check
        CHECK (role <> 'co_instructor' OR expires_at <= created_at + interval '2 days'),
      CONSTRAINT invite_codes_single_use_check CHECK (role = 'co_instructor' OR used_at IS NULL)
    );

    CREATE TABLE topics (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      title varchar(200) NOT NULL,
      position smallint NOT NULL,
      archived_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT topics_course_position_key UNIQUE (course_id, position),
      CONSTRAINT topics_id_course_key UNIQUE (id, course_id)
    );

    CREATE TABLE control_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      type control_event_type NOT NULL,
      title varchar(200) NOT NULL,
      event_date date NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT control_events_id_course_key UNIQUE (id, course_id)
    );
    CREATE INDEX control_events_course_date_idx ON control_events (course_id, event_date);

    CREATE TABLE control_event_topics (
      control_event_id uuid NOT NULL,
      topic_id uuid NOT NULL,
      course_id uuid NOT NULL,
      PRIMARY KEY (control_event_id, topic_id),
      FOREIGN KEY (control_event_id, course_id) REFERENCES control_events (id, course_id) ON DELETE CASCADE,
      FOREIGN KEY (topic_id, course_id) REFERENCES topics (id, course_id) ON DELETE CASCADE
    );
    CREATE INDEX control_event_topics_topic_idx ON control_event_topics (topic_id);

    CREATE TABLE lecture_materials (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL,
      topic_id uuid NOT NULL,
      storage_key varchar(128) NOT NULL CONSTRAINT lecture_materials_storage_key_key UNIQUE,
      original_name varchar(255) NOT NULL,
      size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
      page_count smallint NOT NULL CHECK (page_count BETWEEN 1 AND 60),
      text_tokens integer NOT NULL CHECK (text_tokens BETWEEN 1 AND 40000),
      content_sha256 bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
      uploaded_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (topic_id, course_id) REFERENCES topics (id, course_id) ON DELETE RESTRICT
    );

    CREATE TABLE source_tests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL,
      control_event_id uuid NOT NULL,
      storage_key varchar(128) NOT NULL CONSTRAINT source_tests_storage_key_key UNIQUE,
      original_name varchar(255) NOT NULL,
      size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
      page_count smallint NOT NULL CHECK (page_count BETWEEN 1 AND 60),
      text_tokens integer NOT NULL CHECK (text_tokens BETWEEN 1 AND 40000),
      content_sha256 bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
      time_limit_minutes smallint NOT NULL CHECK (time_limit_minutes BETWEEN 1 AND 240),
      uploaded_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (control_event_id, course_id) REFERENCES control_events (id, course_id) ON DELETE RESTRICT
    );

    CREATE TABLE source_test_structure (
      source_test_id uuid NOT NULL REFERENCES source_tests ON DELETE CASCADE,
      topic_id uuid NOT NULL REFERENCES topics ON DELETE RESTRICT,
      question_type question_type NOT NULL,
      question_count smallint NOT NULL CHECK (question_count BETWEEN 1 AND 100),
      PRIMARY KEY (source_test_id, topic_id, question_type)
    );

    CREATE TABLE mock_tests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      control_event_id uuid NOT NULL CONSTRAINT mock_tests_control_event_key UNIQUE
        REFERENCES control_events ON DELETE RESTRICT,
      source_test_id uuid NOT NULL REFERENCES source_tests ON DELETE RESTRICT,
      published_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      published_at timestamptz NOT NULL DEFAULT now()
    );

    -- ---------- generation ----------
    CREATE TABLE generation_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      type generation_job_type NOT NULL,
      lecture_material_id uuid REFERENCES lecture_materials ON DELETE RESTRICT,
      source_test_id uuid REFERENCES source_tests ON DELETE RESTRICT,
      generation_no smallint NOT NULL DEFAULT 1 CHECK (generation_no >= 1),
      question_count smallint CHECK (question_count BETWEEN 5 AND 20),
      batch_no smallint CHECK (batch_no >= 1),
      idempotency_key bytea NOT NULL CONSTRAINT generation_jobs_idempotency_key UNIQUE
        CHECK (octet_length(idempotency_key) = 32),
      status generation_job_status NOT NULL DEFAULT 'queued',
      attempts_made smallint NOT NULL DEFAULT 0 CHECK (attempts_made BETWEEN 0 AND 3),
      error varchar(1000),
      model varchar(64),
      tokens_in integer NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
      tokens_out integer NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
      cost_usd numeric(10,4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
      drafts_count smallint NOT NULL DEFAULT 0 CHECK (drafts_count >= 0),
      requested_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      finished_at timestamptz,
      CONSTRAINT generation_jobs_source_check CHECK (
        (type = 'lecture_test' AND lecture_material_id IS NOT NULL AND source_test_id IS NULL)
        OR (type = 'mock_questions' AND source_test_id IS NOT NULL AND lecture_material_id IS NULL)),
      CONSTRAINT generation_jobs_question_count_type_check CHECK ((type = 'lecture_test') = (question_count IS NOT NULL)),
      CONSTRAINT generation_jobs_batch_no_type_check CHECK ((type = 'mock_questions') = (batch_no IS NOT NULL))
    );
    CREATE INDEX generation_jobs_created_idx ON generation_jobs (created_at) INCLUDE (cost_usd);
    CREATE INDEX generation_jobs_course_created_idx ON generation_jobs (course_id, created_at DESC)
      INCLUDE (cost_usd, status);

    CREATE TABLE questions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL,
      topic_id uuid NOT NULL,
      type question_type NOT NULL,
      status question_status NOT NULL DEFAULT 'draft',
      source question_source NOT NULL,
      stem text NOT NULL CHECK (char_length(stem) BETWEEN 1 AND 2000),
      explanation text CHECK (char_length(explanation) <= 2000),
      generation_job_id uuid REFERENCES generation_jobs ON DELETE RESTRICT,
      source_test_id uuid REFERENCES source_tests ON DELETE RESTRICT,
      position smallint,
      reject_reason varchar(500),
      approved_by uuid REFERENCES users ON DELETE RESTRICT,
      approved_at timestamptz,
      created_by uuid REFERENCES users ON DELETE RESTRICT,
      replaces_question_id uuid REFERENCES questions ON DELETE RESTRICT,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (topic_id, course_id) REFERENCES topics (id, course_id) ON DELETE RESTRICT,
      CONSTRAINT questions_job_position_key UNIQUE (generation_job_id, position),
      CONSTRAINT questions_manual_check
        CHECK (source <> 'manual' OR (created_by IS NOT NULL AND generation_job_id IS NULL)),
      CONSTRAINT questions_source_test_check CHECK ((source = 'source_test') = (source_test_id IS NOT NULL)),
      CONSTRAINT questions_reject_reason_check CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
      CONSTRAINT questions_approved_check
        CHECK ((status IN ('approved', 'retired')) = (approved_by IS NOT NULL AND approved_at IS NOT NULL))
    );
    CREATE INDEX questions_topic_approved_idx ON questions (topic_id) WHERE status = 'approved';
    CREATE INDEX questions_course_draft_idx ON questions (course_id, created_at) WHERE status = 'draft';

    CREATE TABLE question_options (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      question_id uuid NOT NULL REFERENCES questions ON DELETE CASCADE,
      text varchar(500) NOT NULL,
      is_correct boolean NOT NULL,
      position smallint NOT NULL CHECK (position BETWEEN 1 AND 8),
      CONSTRAINT question_options_question_position_key UNIQUE (question_id, position),
      CONSTRAINT question_options_question_id_key UNIQUE (question_id, id)
    );

    CREATE TABLE question_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      course_id uuid NOT NULL REFERENCES courses ON DELETE RESTRICT,
      question_id uuid NOT NULL REFERENCES questions ON DELETE RESTRICT,
      user_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      reason question_report_reason NOT NULL,
      comment varchar(500),
      status question_report_status NOT NULL DEFAULT 'open',
      resolved_by uuid REFERENCES users ON DELETE RESTRICT,
      resolved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT question_reports_resolved_check CHECK ((status = 'open') = (resolved_at IS NULL))
    );
    CREATE UNIQUE INDEX question_reports_open_key ON question_reports (question_id, user_id)
      WHERE status = 'open';
    CREATE INDEX question_reports_course_open_idx ON question_reports (course_id, created_at)
      WHERE status = 'open';

    -- ---------- testing ----------
    CREATE TABLE attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      course_id uuid REFERENCES courses ON DELETE RESTRICT,
      mode attempt_mode NOT NULL,
      control_event_id uuid REFERENCES control_events ON DELETE RESTRICT,
      status attempt_status NOT NULL DEFAULT 'in_progress',
      started_at timestamptz NOT NULL DEFAULT now(),
      deadline_at timestamptz NOT NULL,
      finished_at timestamptz,
      exit_count smallint NOT NULL DEFAULT 0 CHECK (exit_count >= 0),
      away_ms integer NOT NULL DEFAULT 0 CHECK (away_ms >= 0),
      CONSTRAINT attempts_course_mode_check CHECK ((mode = 'daily_plan') = (course_id IS NULL)),
      CONSTRAINT attempts_control_event_mode_check CHECK ((mode = 'mock_test') = (control_event_id IS NOT NULL)),
      CONSTRAINT attempts_deadline_check CHECK (deadline_at > started_at),
      CONSTRAINT attempts_finished_check CHECK ((status = 'in_progress') = (finished_at IS NULL))
    );
    CREATE INDEX attempts_user_started_idx ON attempts (user_id, started_at DESC);
    CREATE INDEX attempts_in_progress_deadline_idx ON attempts (deadline_at) WHERE status = 'in_progress';
    CREATE UNIQUE INDEX attempts_one_in_progress_uq ON attempts (user_id, mode) WHERE status = 'in_progress';

    CREATE TABLE attempt_questions (
      attempt_id uuid NOT NULL REFERENCES attempts ON DELETE CASCADE,
      question_id uuid NOT NULL REFERENCES questions ON DELETE RESTRICT,
      position smallint NOT NULL,
      option_order smallint[] NOT NULL,
      PRIMARY KEY (attempt_id, question_id),
      CONSTRAINT attempt_questions_attempt_position_key UNIQUE (attempt_id, position)
    );

    CREATE TABLE answers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      attempt_id uuid NOT NULL,
      question_id uuid NOT NULL,
      is_correct boolean NOT NULL,
      voided boolean NOT NULL DEFAULT false,
      answered_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (attempt_id, question_id) REFERENCES attempt_questions (attempt_id, question_id)
        ON DELETE RESTRICT,
      CONSTRAINT answers_attempt_question_key UNIQUE (attempt_id, question_id),
      CONSTRAINT answers_id_question_key UNIQUE (id, question_id)
    );
    CREATE INDEX answers_question_idx ON answers (question_id, answered_at DESC) WHERE NOT voided;

    CREATE TABLE answer_options (
      answer_id uuid NOT NULL,
      option_id uuid NOT NULL,
      question_id uuid NOT NULL,
      PRIMARY KEY (answer_id, option_id),
      FOREIGN KEY (answer_id, question_id) REFERENCES answers (id, question_id) ON DELETE CASCADE,
      FOREIGN KEY (question_id, option_id) REFERENCES question_options (question_id, id) ON DELETE RESTRICT
    );

    -- ---------- scheduling ----------
    CREATE TABLE review_states (
      user_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      topic_id uuid NOT NULL REFERENCES topics ON DELETE RESTRICT,
      ef numeric(4,2) NOT NULL DEFAULT 2.50 CHECK (ef >= 1.30),
      interval_days integer NOT NULL CHECK (interval_days BETWEEN 0 AND 365),
      repetitions integer NOT NULL CHECK (repetitions >= 0),
      next_review date NOT NULL,
      last_quality smallint NOT NULL CHECK (last_quality BETWEEN 0 AND 5),
      reviewed_on date NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, topic_id)
    );
    CREATE INDEX review_states_user_next_idx ON review_states (user_id, next_review);

    -- ---------- monitoring ----------
    CREATE TABLE attempt_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      attempt_id uuid NOT NULL REFERENCES attempts ON DELETE CASCADE,
      client_event_id uuid NOT NULL,
      type attempt_event_type NOT NULL,
      occurred_at timestamptz NOT NULL,
      duration_ms integer CHECK (duration_ms BETWEEN 0 AND 86400000),
      received_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT attempt_events_client_key UNIQUE (attempt_id, client_event_id)
    );
    CREATE INDEX attempt_events_attempt_time_idx ON attempt_events (attempt_id, occurred_at);

    CREATE TABLE mastery_confirmations (
      user_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      topic_id uuid NOT NULL REFERENCES topics ON DELETE RESTRICT,
      confirmed_by uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      confirmed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, topic_id)
    );

    -- ---------- журнал дій ----------
    CREATE TABLE audit_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id uuid NOT NULL REFERENCES users ON DELETE RESTRICT,
      action audit_action NOT NULL,
      entity audit_entity NOT NULL,
      entity_id uuid NOT NULL,
      at timestamptz NOT NULL DEFAULT now(),
      meta jsonb CHECK (jsonb_typeof(meta) = 'object')
    );
    CREATE INDEX audit_log_at_brin ON audit_log USING brin (at);
    CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id, at DESC);
  `.execute(db);
}

/** @param {import('kysely').Kysely<any>} db */
export async function down(db) {
  await sql`
    DROP TABLE audit_log, mastery_confirmations, attempt_events, review_states, answer_options,
      answers, attempt_questions, attempts, question_reports, question_options, questions,
      generation_jobs, mock_tests, source_test_structure, source_tests, lecture_materials,
      control_event_topics, control_events, topics, invite_codes, course_members, courses,
      refresh_tokens, password_reset_tokens, email_verification_tokens, users;
    DROP TYPE audit_entity, audit_action, question_report_status, question_report_reason,
      generation_job_status, generation_job_type, attempt_event_type, attempt_status, attempt_mode,
      question_source, question_status, question_type, control_event_type, course_role;
  `.execute(db);
}
