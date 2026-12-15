export const WIKI_SCHEMA_SURQL = `
DEFINE TABLE IF NOT EXISTS user SCHEMAFULL
	PERMISSIONS
		FOR select, update WHERE id = $auth.id
		FOR create, delete NONE;
DEFINE FIELD IF NOT EXISTS email ON user TYPE string;
DEFINE FIELD IF NOT EXISTS name ON user TYPE string;
DEFINE FIELD IF NOT EXISTS role ON user TYPE string DEFAULT 'editor';
DEFINE FIELD IF NOT EXISTS password ON user TYPE string;
DEFINE FIELD IF NOT EXISTS avatar_color ON user TYPE string DEFAULT '#6366f1';
DEFINE FIELD IF NOT EXISTS created_at ON user TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON user TYPE string;
DEFINE INDEX IF NOT EXISTS user_email_unique ON user FIELDS email UNIQUE;

DEFINE ACCESS IF NOT EXISTS account ON DATABASE TYPE RECORD
	SIGNUP (
		CREATE user SET
			email = $email,
			name = $name,
			role = $role,
			password = crypto::argon2::generate($password),
			avatar_color = $avatar_color,
			created_at = $created_at,
			updated_at = $updated_at
	)
	SIGNIN (
		SELECT * FROM user
		WHERE email = $email AND crypto::argon2::compare(password, $password)
	)
	DURATION FOR TOKEN 7d, FOR SESSION 7d;

DEFINE TABLE IF NOT EXISTS rbac_role SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS slug ON rbac_role TYPE string;
DEFINE FIELD IF NOT EXISTS name ON rbac_role TYPE string;
DEFINE FIELD IF NOT EXISTS description ON rbac_role TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS permissions ON rbac_role TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS page_rules_json ON rbac_role TYPE string DEFAULT '[]';
DEFINE FIELD IF NOT EXISTS is_system ON rbac_role TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS created_at ON rbac_role TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON rbac_role TYPE string;
DEFINE INDEX IF NOT EXISTS rbac_role_slug_unique ON rbac_role FIELDS slug UNIQUE;

DEFINE TABLE IF NOT EXISTS workspace SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS slug ON workspace TYPE string;
DEFINE FIELD IF NOT EXISTS name ON workspace TYPE string;
DEFINE FIELD IF NOT EXISTS description ON workspace TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS icon ON workspace TYPE string DEFAULT '📚';
DEFINE FIELD IF NOT EXISTS home_path ON workspace TYPE string DEFAULT 'home';
DEFINE FIELD IF NOT EXISTS show_drafts_in_sidebar ON workspace TYPE bool DEFAULT true;
DEFINE FIELD IF NOT EXISTS require_approval_for_edits ON workspace TYPE option<bool> DEFAULT false;
DEFINE FIELD IF NOT EXISTS is_default ON workspace TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS created_at ON workspace TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON workspace TYPE string;
DEFINE INDEX IF NOT EXISTS workspace_slug_unique ON workspace FIELDS slug UNIQUE;

DEFINE TABLE IF NOT EXISTS folder SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON folder TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS path ON folder TYPE string;
DEFINE FIELD IF NOT EXISTS label ON folder TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS icon ON folder TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS created_at ON folder TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON folder TYPE string;
DEFINE INDEX IF NOT EXISTS folder_workspace_path_unique ON folder FIELDS workspace_id, path UNIQUE;
DEFINE INDEX IF NOT EXISTS folder_workspace_idx ON folder FIELDS workspace_id;

DEFINE ANALYZER IF NOT EXISTS wiki_fts TOKENIZERS blank, class, punct FILTERS lowercase, ascii, edgengram(2,15);

DEFINE TABLE IF NOT EXISTS page SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON page TYPE option<string> DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS path ON page TYPE string;
DEFINE FIELD IF NOT EXISTS title ON page TYPE string;
DEFINE FIELD IF NOT EXISTS description ON page TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS icon ON page TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS content ON page TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS tags ON page TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS publish_state ON page TYPE string DEFAULT 'published';
DEFINE FIELD IF NOT EXISTS is_pinned ON page TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS is_locked ON page TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS outbound_targets ON page TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS created_at ON page TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON page TYPE string;
REMOVE INDEX IF EXISTS page_path_unique ON page;
DEFINE INDEX IF NOT EXISTS page_workspace_path_unique ON page FIELDS workspace_id, path UNIQUE;
DEFINE INDEX IF NOT EXISTS page_workspace_idx ON page FIELDS workspace_id;
DEFINE INDEX IF NOT EXISTS page_title_fts ON page FIELDS title FULLTEXT ANALYZER wiki_fts BM25;
DEFINE INDEX IF NOT EXISTS page_path_fts ON page FIELDS path FULLTEXT ANALYZER wiki_fts BM25;
DEFINE INDEX IF NOT EXISTS page_desc_fts ON page FIELDS description FULLTEXT ANALYZER wiki_fts BM25;
DEFINE INDEX IF NOT EXISTS page_content_fts ON page FIELDS content FULLTEXT ANALYZER wiki_fts BM25;

DEFINE TABLE IF NOT EXISTS page_version SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON page_version TYPE option<string> DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS page_id ON page_version TYPE string;
DEFINE FIELD IF NOT EXISTS version_number ON page_version TYPE int;
DEFINE FIELD IF NOT EXISTS action ON page_version TYPE string;
DEFINE FIELD IF NOT EXISTS path ON page_version TYPE string;
DEFINE FIELD IF NOT EXISTS title ON page_version TYPE string;
DEFINE FIELD IF NOT EXISTS description ON page_version TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS content ON page_version TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS tags ON page_version TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS reason ON page_version TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS created_at ON page_version TYPE string;
DEFINE INDEX IF NOT EXISTS page_version_page_idx ON page_version FIELDS page_id;
DEFINE INDEX IF NOT EXISTS page_version_workspace_idx ON page_version FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS links_to TYPE RELATION FROM page TO page;

DEFINE TABLE IF NOT EXISTS page_comment SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON page_comment TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS page_id ON page_comment TYPE string;
DEFINE FIELD IF NOT EXISTS parent_id ON page_comment TYPE option<string>;
DEFINE FIELD IF NOT EXISTS author_id ON page_comment TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS author_name ON page_comment TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS body ON page_comment TYPE string;
DEFINE FIELD IF NOT EXISTS quote_text ON page_comment TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS section_id ON page_comment TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS is_resolved ON page_comment TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS created_at ON page_comment TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON page_comment TYPE string;
DEFINE INDEX IF NOT EXISTS page_comment_page_idx ON page_comment FIELDS page_id;
DEFINE INDEX IF NOT EXISTS page_comment_workspace_idx ON page_comment FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS edit_proposal SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON edit_proposal TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS page_id ON edit_proposal TYPE string;
DEFINE FIELD IF NOT EXISTS page_path ON edit_proposal TYPE string;
DEFINE FIELD IF NOT EXISTS base_version_number ON edit_proposal TYPE int DEFAULT 1;
DEFINE FIELD IF NOT EXISTS proposed_title ON edit_proposal TYPE string;
DEFINE FIELD IF NOT EXISTS proposed_description ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS proposed_icon ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS proposed_content ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS proposed_tags ON edit_proposal TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS proposed_publish_state ON edit_proposal TYPE string DEFAULT 'published';
DEFINE FIELD IF NOT EXISTS reason ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS status ON edit_proposal TYPE string DEFAULT 'pending';
DEFINE FIELD IF NOT EXISTS author_id ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS author_name ON edit_proposal TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS reviewer_id ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS reviewer_name ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS review_note ON edit_proposal TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS created_at ON edit_proposal TYPE string;
DEFINE FIELD IF NOT EXISTS reviewed_at ON edit_proposal TYPE string DEFAULT '';
DEFINE INDEX IF NOT EXISTS edit_proposal_workspace_idx ON edit_proposal FIELDS workspace_id;
DEFINE INDEX IF NOT EXISTS edit_proposal_status_idx ON edit_proposal FIELDS status;

DEFINE TABLE IF NOT EXISTS drawing SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON drawing TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS title ON drawing TYPE string;
DEFINE FIELD IF NOT EXISTS description ON drawing TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS scene_json ON drawing TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS element_count ON drawing TYPE int DEFAULT 0;
DEFINE FIELD IF NOT EXISTS created_by ON drawing TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS created_at ON drawing TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON drawing TYPE string;
DEFINE INDEX IF NOT EXISTS drawing_workspace_idx ON drawing FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS asset SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON asset TYPE option<string> DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS file_name ON asset TYPE string;
DEFINE FIELD IF NOT EXISTS stored_name ON asset TYPE string;
DEFINE FIELD IF NOT EXISTS mime_type ON asset TYPE string;
DEFINE FIELD IF NOT EXISTS kind ON asset TYPE string;
DEFINE FIELD IF NOT EXISTS size_bytes ON asset TYPE int;
DEFINE FIELD IF NOT EXISTS created_at ON asset TYPE string;
DEFINE INDEX IF NOT EXISTS asset_stored_unique ON asset FIELDS stored_name UNIQUE;
DEFINE INDEX IF NOT EXISTS asset_workspace_idx ON asset FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS mcp_token SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS user_id ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS owner_name ON mcp_token TYPE string DEFAULT 'User';
DEFINE FIELD IF NOT EXISTS workspace_id ON mcp_token TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS name ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS token_hash ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS key_prefix ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS key_tail ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS scopes ON mcp_token TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS expires_at ON mcp_token TYPE string;
DEFINE FIELD IF NOT EXISTS last_used_at ON mcp_token TYPE option<string>;
DEFINE FIELD IF NOT EXISTS is_revoked ON mcp_token TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS created_at ON mcp_token TYPE string;
DEFINE INDEX IF NOT EXISTS mcp_token_hash_unique ON mcp_token FIELDS token_hash UNIQUE;
DEFINE INDEX IF NOT EXISTS mcp_token_user_idx ON mcp_token FIELDS user_id;
DEFINE INDEX IF NOT EXISTS mcp_token_workspace_idx ON mcp_token FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS workspace_settings SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS site_title ON workspace_settings TYPE string DEFAULT 'Local Wiki KB';
DEFINE FIELD IF NOT EXISTS site_description ON workspace_settings TYPE string DEFAULT 'SvelteKit + SurrealDB Local Knowledge Base';
DEFINE FIELD IF NOT EXISTS home_path ON workspace_settings TYPE string DEFAULT 'home';
DEFINE FIELD IF NOT EXISTS show_drafts_in_sidebar ON workspace_settings TYPE bool DEFAULT true;
DEFINE FIELD IF NOT EXISTS updated_at ON workspace_settings TYPE string;

DEFINE TABLE IF NOT EXISTS note SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON note TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS title ON note TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS content ON note TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS tags ON note TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS color ON note TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS is_pinned ON note TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS is_archived ON note TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS is_daily ON note TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS daily_date ON note TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS linked_page_path ON note TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS author_id ON note TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS author_name ON note TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS created_at ON note TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON note TYPE string;
DEFINE INDEX IF NOT EXISTS note_workspace_idx ON note FIELDS workspace_id;
DEFINE INDEX IF NOT EXISTS note_daily_idx ON note FIELDS workspace_id, daily_date;
DEFINE INDEX IF NOT EXISTS note_title_fts ON note FIELDS title FULLTEXT ANALYZER wiki_fts BM25;
DEFINE INDEX IF NOT EXISTS note_content_fts ON note FIELDS content FULLTEXT ANALYZER wiki_fts BM25;

DEFINE TABLE IF NOT EXISTS saved_question SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON saved_question TYPE string;
DEFINE FIELD IF NOT EXISTS user_id ON saved_question TYPE string;
DEFINE FIELD IF NOT EXISTS question ON saved_question TYPE string;
DEFINE FIELD IF NOT EXISTS created_at ON saved_question TYPE string;
DEFINE INDEX IF NOT EXISTS saved_question_owner ON saved_question FIELDS workspace_id, user_id;

DEFINE TABLE IF NOT EXISTS kanban_board SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON kanban_board TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS title ON kanban_board TYPE string;
DEFINE FIELD IF NOT EXISTS description ON kanban_board TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS icon ON kanban_board TYPE string DEFAULT '📋';
DEFINE FIELD IF NOT EXISTS columns_json ON kanban_board TYPE string DEFAULT '[]';
DEFINE FIELD IF NOT EXISTS is_default ON kanban_board TYPE bool DEFAULT false;
DEFINE FIELD IF NOT EXISTS created_by ON kanban_board TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS created_at ON kanban_board TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON kanban_board TYPE string;
DEFINE INDEX IF NOT EXISTS kanban_board_workspace_idx ON kanban_board FIELDS workspace_id;

DEFINE TABLE IF NOT EXISTS kanban_task SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON kanban_task TYPE string DEFAULT 'default';
DEFINE FIELD IF NOT EXISTS board_id ON kanban_task TYPE string;
DEFINE FIELD IF NOT EXISTS column_id ON kanban_task TYPE string;
DEFINE FIELD IF NOT EXISTS position ON kanban_task TYPE int DEFAULT 0;
DEFINE FIELD IF NOT EXISTS title ON kanban_task TYPE string;
DEFINE FIELD IF NOT EXISTS description ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS priority ON kanban_task TYPE string DEFAULT 'medium';
DEFINE FIELD IF NOT EXISTS due_date ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS tags ON kanban_task TYPE array<string> DEFAULT [];
DEFINE FIELD IF NOT EXISTS assignee_id ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS assignee_name ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS checklist_json ON kanban_task TYPE string DEFAULT '[]';
DEFINE FIELD IF NOT EXISTS linked_page_path ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS linked_note_id ON kanban_task TYPE string DEFAULT '';
DEFINE FIELD IF NOT EXISTS created_by ON kanban_task TYPE string DEFAULT 'Local Author';
DEFINE FIELD IF NOT EXISTS created_at ON kanban_task TYPE string;
DEFINE FIELD IF NOT EXISTS updated_at ON kanban_task TYPE string;
DEFINE INDEX IF NOT EXISTS kanban_task_workspace_idx ON kanban_task FIELDS workspace_id;
DEFINE INDEX IF NOT EXISTS kanban_task_board_idx ON kanban_task FIELDS board_id;
DEFINE INDEX IF NOT EXISTS kanban_task_title_fts ON kanban_task FIELDS title FULLTEXT ANALYZER wiki_fts BM25;
DEFINE INDEX IF NOT EXISTS kanban_task_desc_fts ON kanban_task FIELDS description FULLTEXT ANALYZER wiki_fts BM25;
`;
