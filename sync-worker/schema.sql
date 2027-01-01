-- Підписки: until = коли закінчується тиждень (мс); day і view = який графік людина вже бачила; reminded = про яке відключення нагадали.
CREATE TABLE IF NOT EXISTS subs (chat INTEGER NOT NULL, queue TEXT NOT NULL, until INTEGER NOT NULL, day TEXT NOT NULL DEFAULT '', view TEXT NOT NULL DEFAULT '', reminded TEXT NOT NULL DEFAULT '', PRIMARY KEY (chat, queue));
-- Години, у які людина хоче отримувати нагадування (0 і 24 = уся доба); ahead = за скільки хвилин до відключення нагадати.
CREATE TABLE IF NOT EXISTS chats (chat INTEGER PRIMARY KEY, start INTEGER NOT NULL, stop INTEGER NOT NULL, ahead INTEGER NOT NULL DEFAULT 30);
-- Тижневі графіки черг Укрзалізниці; place = запит до API з однією адресою цієї черги, не пов'язаний із підписником.
CREATE TABLE IF NOT EXISTS uz (id TEXT PRIMARY KEY, number TEXT NOT NULL, place TEXT NOT NULL, week TEXT NOT NULL, checked INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, chat INTEGER NOT NULL, until INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
