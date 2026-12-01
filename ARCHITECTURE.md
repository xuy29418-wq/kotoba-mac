# Kotoba architecture

Kotoba runs an AppKit window with a bundled WKWebView frontend on Apple Silicon macOS 13 or later. SQLite is the learning store. The native process owns the filesystem, Keychain, system dictionary, OCR, speech and HTTP clients.

## Storage and compatibility

The application library is in `~/Library/Application Support/Kotoba`. An additive migration introduces `lang` on cards and decks. The default is Japanese. Card IDs, deck IDs, review logs, scheduling fields and stored audio references carry forward. A new library gets 16 Japanese words, 12 English words, two short readings and an inbox.

| Table | Purpose |
| --- | --- |
| decks | Title, group, order, language, pin and archive flags |
| cards | Vocabulary, pronunciation, examples, origins and FSRS state |
| revlog | Ratings and state snapshots for exact undo |
| books | Chapters, attached originals and reading position |
| chats | Per-card or per-book conversation history |
| study_sessions | Completed study, dictation and exam rounds, with a snapshot of each practiced word |
| dictation_progress | Dictation cursor, question order, drafts and grades per deck and drill |
| settings | Ordinary learning preferences, including optional FSRS sync for dictation |
| anki_source_notes | Prior source explanations for read-only Anki sync |

English cards use reading for IPA, pitch for an optional level and an empty furigana field. In both languages examples with type `変` carry a named form. Study, dictation, reader and lexicon share the phonetic renderer. Each rating changes the card and appends its undo log in one transaction.

## App boundary

The bridge accepts calls from the main app frame. `kotoba://app/` serves bundled resources, `kotoba://media/` reads Anki media, and `kotoba://cache/` serves library audio. Anki collection reads operate on temporary snapshots including uncheckpointed WAL frames. APKG uses its own temporary SQLite file and reads both classic archives and modern Zstandard members.

| Operation | RPC entry points |
| --- | --- |
| Startup and review | bootstrap, getStudyQueue, rateCard, undoReview |
| Session history | saveStudySession, listStudySessions, deleteStudySession |
| Dictation resume | getDictationProgress, saveDictationProgress, resetDictationProgress |
| Cards and decks | searchCards, saveCard, batchSaveCards, updateCardMeta, deleteCard, saveDeck, deleteDeck, importDeck, exportDeck |
| Sources | pickDeckFiles, readDeckFile, extractBatch, cancelExtraction, listAnki, syncAnki |
| Books | listBooks, getBook, saveBookProgress, importText, importFiles, pasteImage, deleteBook |
| Tutor and audio | chat, getChat, saveChat, lookup, providerStatus, providerVoices, providerTest, providerSave, providerSkip, providerPreview, providerStop, tts |
| Preferences and backup | getAnalytics, saveSettings, exportBackup, revealData |

The iPhone and Mac hosts both dispatch learning calls through `LibraryRPC`. The Windows host implements the same learning calls in Rust. Each study round draws up to 20 cards. A reviewed card reaches mastered status at 14 days of FSRS stability. Archiving a deck keeps its cards, while session snapshots retain their original words and titles even after a deck is deleted.

Database work runs on one writer queue. Deck imports and deletion use transactions. The importer extracts and previews editable vocabulary before committing it. PDFKit, Vision and the existing document parser handle local text. Only the multimodal option supplies image data to a provider. Provider settings store endpoint-scoped random references. Secret bytes stay in the login Keychain. Backups exclude provider configuration. Sharing a vocabulary deck omits personal notes, reading origins, chat history and learning progress.

The native self-tests construct temporary stores. Window QA creates a temporary library, an ephemeral web data store, in-memory credentials and a simulated transport. Only screenshots and the report are written to the requested QA output directory.

## Third-party software

Zstandard 1.5.7 supplies the BSD-licensed single-file decoder. SwiftMP3 supplies the MIT-licensed encoder used for VOICEVOX PCM audio. Notices are bundled under `Web/licenses/`.
