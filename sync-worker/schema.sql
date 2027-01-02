-- Підписки: until = коли закінчується тиждень (мс); day і view = який графік людина вже бачила; reminded = про яке відключення нагадали.
CREATE TABLE IF NOT EXISTS subs (chat INTEGER NOT NULL, queue TEXT NOT NULL, until INTEGER NOT NULL, day TEXT NOT NULL DEFAULT '', view TEXT NOT NULL DEFAULT '', reminded TEXT NOT NULL DEFAULT '', reminded2 TEXT NOT NULL DEFAULT '', PRIMARY KEY (chat, queue));
-- Години, у які людина хоче отримувати нагадування (0 і 24 = уся доба); ahead = за скільки хвилин до відключення нагадати; ahead2 = друге нагадування в оплачених (0 = немає); active = до якого часу бот працює без перезапуску; paid = до якого часу оплачено (мс); asking = коли бот попросив написати свою справу; auto = на скільки місяців поновлювати (0 = не поновлювати).
CREATE TABLE IF NOT EXISTS chats (chat INTEGER PRIMARY KEY, start INTEGER NOT NULL, stop INTEGER NOT NULL, ahead INTEGER NOT NULL DEFAULT 30, ahead2 INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0, paid INTEGER NOT NULL DEFAULT 0, asking INTEGER NOT NULL DEFAULT 0, auto INTEGER NOT NULL DEFAULT 0);
-- Тижневі графіки черг Укрзалізниці; place = запит до API з однією адресою цієї черги, не пов'язаний із підписником.
CREATE TABLE IF NOT EXISTS uz (id TEXT PRIMARY KEY, number TEXT NOT NULL, place TEXT NOT NULL, week TEXT NOT NULL, checked INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, chat INTEGER NOT NULL, until INTEGER NOT NULL, kind INTEGER NOT NULL DEFAULT 1, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Номери повідомлень за останню добу, щоб прибрати їх із чату.
CREATE TABLE IF NOT EXISTS msgs (chat INTEGER NOT NULL, id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat, id));
-- Оплати: contact = відбиток телефону чи пошти (не самі контакти), paid = коли оплачено, chat = хто активував.
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, created INTEGER NOT NULL, amount INTEGER NOT NULL, months INTEGER NOT NULL DEFAULT 1, auto INTEGER NOT NULL DEFAULT 0, contact TEXT NOT NULL, code TEXT NOT NULL UNIQUE, paid INTEGER NOT NULL DEFAULT 0, chat INTEGER);
CREATE INDEX IF NOT EXISTS orders_contact ON orders (contact);
-- Номери, для яких нагадування безкоштовні назавжди (відбитки, як в orders.contact).
CREATE TABLE IF NOT EXISTS free (contact TEXT PRIMARY KEY);
-- Справи перед відключенням; ahead = за скільки хвилин нагадати (0 = час ще не вибрано); reminded = «день|початки відключень», про які вже нагадали.
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, chat INTEGER NOT NULL, text TEXT NOT NULL, ahead INTEGER NOT NULL DEFAULT 0, reminded TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS tasks_chat ON tasks (chat);
