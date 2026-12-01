let databaseSchema = """
    CREATE TABLE IF NOT EXISTS decks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      lang TEXT NOT NULL DEFAULT 'ja',
      group_name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      lang TEXT NOT NULL DEFAULT 'ja',
      card_type TEXT NOT NULL DEFAULT 'vocab',
      word TEXT NOT NULL,
      reading TEXT NOT NULL DEFAULT '',
      furigana TEXT NOT NULL DEFAULT '',
      pitch TEXT NOT NULL DEFAULT '',
      pos TEXT NOT NULL DEFAULT '',
      meaning TEXT NOT NULL DEFAULT '',
      variants TEXT NOT NULL DEFAULT '',
      audio_file TEXT NOT NULL DEFAULT '',
      examples_json TEXT NOT NULL DEFAULT '[]',
      origins_json TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      starred INTEGER NOT NULL DEFAULT 0,
      suspended INTEGER NOT NULL DEFAULT 0,
      user_edited INTEGER NOT NULL DEFAULT 0,
      freq_order INTEGER NOT NULL DEFAULT 999999,

      state INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL DEFAULT 0,
      stability REAL NOT NULL DEFAULT 0,
      difficulty REAL NOT NULL DEFAULT 0,
      elapsed_days REAL NOT NULL DEFAULT 0,
      scheduled_days REAL NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      learning_step INTEGER NOT NULL DEFAULT 0,
      last_review_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_cards_deck_state_due ON cards(deck_id, suspended, state, due_at, freq_order);
    CREATE INDEX IF NOT EXISTS idx_cards_word ON cards(word);
    CREATE INDEX IF NOT EXISTS idx_cards_reading ON cards(reading);

    -- Last imported grammar explanation distinguishes source revisions from personal edits.
    CREATE TABLE IF NOT EXISTS anki_source_notes (
      card_id TEXT PRIMARY KEY,
      original_note TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS revlog (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL,
      deck_id TEXT NOT NULL,
      rating INTEGER NOT NULL,
      mode TEXT NOT NULL DEFAULT 'srs',
      prev_state_json TEXT NOT NULL,
      new_state INTEGER NOT NULL,
      scheduled_days REAL NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      reviewed_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_revlog_reviewed_at ON revlog(reviewed_at);
    CREATE INDEX IF NOT EXISTS idx_revlog_card_id ON revlog(card_id);

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      filename TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT 'txt',
      original_file TEXT NOT NULL DEFAULT '',
      ocr INTEGER NOT NULL DEFAULT 0,
      chapters_json TEXT NOT NULL DEFAULT '[]',
      reading_chapter INTEGER NOT NULL DEFAULT 0,
      reading_scroll REAL NOT NULL DEFAULT 0,
      imported_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      messages_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS study_sessions (
      id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      deck_title TEXT NOT NULL DEFAULT '',
      deck_lang TEXT NOT NULL DEFAULT 'ja',
      kind TEXT NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      score INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      items_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_created ON study_sessions(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_deck ON study_sessions(deck_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS dictation_progress (
      deck_id TEXT NOT NULL,
      drill_type TEXT NOT NULL,
      progress_json TEXT NOT NULL,
      PRIMARY KEY (deck_id, drill_type)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    """
