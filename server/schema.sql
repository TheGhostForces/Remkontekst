-- РемКонтекст: схема БД (PostgreSQL 16). Выполняется сервером при старте, повторный запуск безопасен.

CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO app_meta(key,value) VALUES('offline_epoch',gen_random_uuid()::text) ON CONFLICT DO NOTHING;

-- 3. Сотрудники
CREATE TABLE IF NOT EXISTS users (
  id         int PRIMARY KEY,
  full_name  text NOT NULL UNIQUE,
  role       text NOT NULL CHECK (role IN ('director','manager','estimator','foreman','accountant','buyer')),
  phone      text,
  active     boolean NOT NULL DEFAULT true
);

-- 12. Поставщики
CREATE TABLE IF NOT EXISTS suppliers (
  id             int PRIMARY KEY,
  name           text NOT NULL UNIQUE,
  contact_person text,
  phone          text
);

-- 2. Клиенты
CREATE TABLE IF NOT EXISTS clients (
  id            int PRIMARY KEY,
  full_name     text NOT NULL,
  phone         text,
  email         text,
  passport_data text,
  note          text
);

-- 1. Объекты
CREATE TABLE IF NOT EXISTS properties (
  id            int PRIMARY KEY,
  address       text NOT NULL,
  client_id     int NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  manager_id    int REFERENCES users(id),
  foreman_id    int REFERENCES users(id),
  status        text NOT NULL DEFAULT 'measure' CHECK (status IN ('measure','rough','finish','done','alarm')),
  funnel_stage  text NOT NULL DEFAULT 'Лид' CHECK (funnel_stage IN ('Лид','Договор','В работе','Пауза','Сдан')),
  property_type text,
  total_area    numeric(8,2) NOT NULL CHECK (total_area > 0),
  contract_date date,
  work_start    date,
  planned_due   date,
  map_x         numeric(5,2),
  map_y         numeric(5,2),
  cadastre_no   text,
  keys_info     text,
  notes         text,
  contract_no   text,
  handed        boolean NOT NULL DEFAULT false,
  alarm         boolean NOT NULL DEFAULT false,
  act_signed    boolean NOT NULL DEFAULT false
);

-- 5. Номенклатура (работы и материалы)
CREATE TABLE IF NOT EXISTS items (
  id                 int PRIMARY KEY,
  name               text NOT NULL,
  unit               text NOT NULL,
  item_type          text NOT NULL CHECK (item_type IN ('work','material')),
  avg_purchase_price numeric(12,2),
  sale_price         numeric(12,2),
  sku                text,
  supplier_id        int REFERENCES suppliers(id),
  min_stock          numeric(12,2)
);

-- 4. Сметы (версии; последняя — рабочая, status = 'active')
CREATE TABLE IF NOT EXISTS estimates (
  id           int PRIMARY KEY,
  property_id  int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  version_no   text NOT NULL,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  status       text NOT NULL CHECK (status IN ('active','archived')),
  created_on   date,
  approved_at  date
);

-- 6. Позиции сметы
CREATE TABLE IF NOT EXISTS estimate_lines (
  id          int PRIMARY KEY,
  estimate_id int NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
  item_id     int NOT NULL REFERENCES items(id),
  quantity    numeric(12,2) NOT NULL CHECK (quantity >= 0),
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total  numeric(14,2) NOT NULL,
  stage_key   text NOT NULL,
  title       text NOT NULL,
  factor      numeric(8,3),
  auto_qty    boolean NOT NULL DEFAULT true,
  crew_id     int REFERENCES users(id)
);

-- 7. Этапы / задачи
CREATE TABLE IF NOT EXISTS tasks (
  id                  int PRIMARY KEY,
  property_id         int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  name                text NOT NULL,
  parent_task_id      int REFERENCES tasks(id) ON DELETE SET NULL,
  assignee_id         int REFERENCES users(id),
  planned_start       date,
  planned_end         date,
  actual_start        date,
  actual_end          date,
  status              text NOT NULL DEFAULT 'wait' CHECK (status IN ('wait','work','done')),
  predecessor_task_id int REFERENCES tasks(id) ON DELETE SET NULL,
  stage_key           text NOT NULL,
  duration_days       int NOT NULL CHECK (duration_days > 0),
  delay_days          int NOT NULL DEFAULT 0
);
-- у этапа может быть несколько предшественников (ламинат ждёт и стяжку, и покраску)
CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id       int NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id int NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id)
);

-- 8. Склад
CREATE TABLE IF NOT EXISTS warehouse_inventory (
  id           serial PRIMARY KEY,
  item_id      int NOT NULL REFERENCES items(id),
  location_type text NOT NULL CHECK (location_type IN ('central','object','transit')),
  location_id  int NOT NULL DEFAULT 0,           -- для 'object' — id объекта
  quantity     numeric(12,2) NOT NULL DEFAULT 0,
  reserved_qty numeric(12,2) NOT NULL DEFAULT 0,
  UNIQUE (item_id, location_type, location_id)
);

-- 9. Движения материалов
CREATE TABLE IF NOT EXISTS transactions (
  id           serial PRIMARY KEY,
  item_id      int NOT NULL REFERENCES items(id),
  warehouse_id int REFERENCES warehouse_inventory(id) ON DELETE SET NULL,
  property_id  int REFERENCES properties(id) ON DELETE CASCADE,
  quantity     numeric(12,2) NOT NULL,
  op_type      text NOT NULL,
  task_id      int REFERENCES tasks(id) ON DELETE SET NULL,
  task_name    text,
  author_id    int REFERENCES users(id),
  op_time      text
);

-- 10. Ежедневные отчёты / чек-листы
CREATE TABLE IF NOT EXISTS daily_reports (
  id             serial PRIMARY KEY,
  task_id        int NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  author_id      int REFERENCES users(id),
  status         text NOT NULL,
  comment        text,
  photos         text[] NOT NULL DEFAULT '{}',
  checklist_data jsonb NOT NULL DEFAULT '[]'
);

-- 11. Платежи
CREATE TABLE IF NOT EXISTS payments (
  id           int PRIMARY KEY,
  property_id  int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  payment_no   int NOT NULL,
  label        text NOT NULL,
  pct          numeric(5,2) NOT NULL,
  amount       numeric(14,2) NOT NULL,
  planned_date date,
  actual_date  date,
  status       text NOT NULL CHECK (status IN ('paid','pending'))
);

-- 13. Заявки на закупку
CREATE TABLE IF NOT EXISTS purchase_orders (
  id           int PRIMARY KEY,
  supplier_id  int NOT NULL REFERENCES suppliers(id),
  author_id    int REFERENCES users(id),
  status       text NOT NULL,
  total_amount numeric(14,2) NOT NULL DEFAULT 0
);

-- Дополнительные таблицы (нужны интерфейсу)
CREATE TABLE IF NOT EXISTS cart_items (          -- корзина заявки (голосовой ввод с объектов)
  id serial PRIMARY KEY, item_id int NOT NULL REFERENCES items(id), quantity numeric(12,2) NOT NULL, author text
);
CREATE TABLE IF NOT EXISTS property_photos (
  id serial PRIMARY KEY, property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  room text NOT NULL, phase text NOT NULL CHECK (phase IN ('До','В процессе','После')), photo_date date, hue int
);
CREATE TABLE IF NOT EXISTS timeline_events (     -- неизменяемая лента: кто, когда, с какого IP
  id serial PRIMARY KEY, property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  event_date date NOT NULL, event_time text, actor text NOT NULL, event_text text NOT NULL, ip text
);
CREATE TABLE IF NOT EXISTS claims (              -- рекламации
  id serial PRIMARY KEY, property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  claim_text text NOT NULL, status text NOT NULL CHECK (status IN ('new','work','closed')),
  priority text NOT NULL DEFAULT 'Блокирующий', created_ms bigint, reaction_time text
);
CREATE TABLE IF NOT EXISTS change_requests (     -- согласования с клиентом
  property_id int PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  status text NOT NULL, line_id int, qty numeric(12,2), request_text text, options jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id serial PRIMARY KEY, property_id int REFERENCES properties(id) ON DELETE CASCADE,
  kind text NOT NULL, message text NOT NULL, op_time text
);

CREATE INDEX IF NOT EXISTS ix_properties_manager ON properties(manager_id);
CREATE INDEX IF NOT EXISTS ix_tasks_property ON tasks(property_id);
CREATE INDEX IF NOT EXISTS ix_lines_estimate ON estimate_lines(estimate_id);
CREATE INDEX IF NOT EXISTS ix_tx_property ON transactions(property_id);
CREATE INDEX IF NOT EXISTS ix_payments_property ON payments(property_id);

-- Справочники
INSERT INTO users(id,full_name,role,phone) VALUES
 (1,'Орлов Д.','manager','+7 495 100-00-01'),(2,'Лебедева Н.','manager','+7 495 100-00-02'),
 (3,'Громов П.','foreman','+7 916 100-00-03'),(4,'Фомин К.','foreman','+7 916 100-00-04'),(5,'Ершов А.','foreman','+7 916 100-00-05'),
 (6,'Ковалёв С.','director','+7 495 100-00-06'),(7,'Мельникова Т.','accountant','+7 495 100-00-07')
ON CONFLICT DO NOTHING;
INSERT INTO suppliers(id,name,contact_person,phone) VALUES
 (1,'СтройМаркет','Алексей','+7 495 120-44-10'),(2,'Тиккурила Центр','Марина','+7 495 330-18-02'),(3,'ПаркетСити','Игорь','+7 499 640-77-31')
ON CONFLICT DO NOTHING;
INSERT INTO items(id,name,unit,item_type,avg_purchase_price,sale_price,sku,supplier_id,min_stock) VALUES
 (1,'Ротбанд Knauf, 30 кг','мешок','material',560,640,'KN-R30',1,50),
 (2,'Кабель ВВГнг 3×2.5','п.м.','material',80,95,'VV-325',1,300),
 (3,'Гофра ПВХ 20 мм','п.м.','material',15,22,'GF-20',1,200),
 (4,'Подрозетник 68 мм','шт','material',22,35,'PD-68',1,100),
 (5,'Краска Tikkurila Euro Power 7, 9 л','банка','material',3400,3900,'TK-EP7-9',2,12),
 (6,'Клей плиточный Ceresit CM11','мешок','material',440,520,'CR-CM11',1,20),
 (7,'Ламинат 33 класс, Дуб светлый','м²','material',1050,1250,'LM-33-DS',3,60),
 (8,'Грунтовка глубокого проникновения','л','material',70,95,'GR-10',1,10)
ON CONFLICT DO NOTHING;

-- ===== v2: вход, роли, файлы, смены, позиции заказов =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS login text UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
CREATE TABLE IF NOT EXISTS offline_receipts (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS hourly_rate numeric(10,2);
INSERT INTO users(id,full_name,role,phone) VALUES
 (8,'Сидоров Ю.','estimator','+7 495 100-00-08'),(9,'Тихонов В.','buyer','+7 495 100-00-09')
ON CONFLICT DO NOTHING;
UPDATE users SET login = CASE id WHEN 1 THEN 'orlov' WHEN 2 THEN 'lebedeva' WHEN 3 THEN 'gromov' WHEN 4 THEN 'fomin'
  WHEN 5 THEN 'ershov' WHEN 6 THEN 'kovalev' WHEN 7 THEN 'melnikova' WHEN 8 THEN 'sidorov' WHEN 9 THEN 'tikhonov' END
  WHERE login IS NULL;
UPDATE users SET hourly_rate = CASE role WHEN 'foreman' THEN 450 ELSE 0 END WHERE hourly_rate IS NULL;
ALTER TABLE users ALTER COLUMN hourly_rate SET DEFAULT 0;
ALTER TABLE users ALTER COLUMN hourly_rate SET NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_version int NOT NULL DEFAULT 0;

ALTER TABLE properties ADD COLUMN IF NOT EXISTS lat numeric(9,6);
ALTER TABLE properties ADD COLUMN IF NOT EXISTS lng numeric(9,6);
ALTER TABLE properties ADD COLUMN IF NOT EXISTS district text;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'unverified' CHECK(location_source IN ('unverified','demo','manual'));
UPDATE properties SET location_source='demo' WHERE location_source='unverified' AND id BETWEEN 1 AND 6
  AND contract_no='Д-'||(2026000+id*13)::text AND lat=round(55.32+id*0.0013,6) AND lng=round(38.65+id*0.0021,6);

CREATE TABLE IF NOT EXISTS files (               -- загруженные фото и документы (сами файлы — в томе /data/uploads)
  id           serial PRIMARY KEY,
  property_id  int REFERENCES properties(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('photo','document')),
  title        text,
  mime         text NOT NULL,
  size         int NOT NULL,
  storage_name text NOT NULL,
  uploaded_by  text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE property_photos ADD COLUMN IF NOT EXISTS file_id int REFERENCES files(id) ON DELETE SET NULL;
ALTER TABLE files ADD COLUMN IF NOT EXISTS internal_report boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS field_entries (
  id serial PRIMARY KEY,
  property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('task','photo','report')),
  task_id int REFERENCES tasks(id) ON DELETE CASCADE,
  photo_id int REFERENCES property_photos(id) ON DELETE CASCADE,
  author_id int NOT NULL REFERENCES users(id),
  body text NOT NULL CHECK(length(body)<=2000),
  file_id int REFERENCES files(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='photo' AND photo_id IS NOT NULL AND task_id IS NULL)
    OR (kind IN ('task','report') AND task_id IS NOT NULL AND photo_id IS NULL)),
  CHECK (file_id IS NULL OR kind='report')
);
CREATE INDEX IF NOT EXISTS ix_field_entries_task ON field_entries(property_id,kind,task_id,id DESC);
CREATE INDEX IF NOT EXISTS ix_field_entries_photo ON field_entries(property_id,photo_id,id DESC);
ALTER TABLE field_entries ADD COLUMN IF NOT EXISTS occurred_at timestamptz;

CREATE TABLE IF NOT EXISTS field_jobs (
  id uuid PRIMARY KEY,
  property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('assignment','defect')),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 1000),
  work_date date NOT NULL,
  created_by int NOT NULL REFERENCES users(id),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_field_jobs_property ON field_jobs(property_id,work_date,id);
CREATE TABLE IF NOT EXISTS field_job_media (
  job_id uuid NOT NULL REFERENCES field_jobs(id) ON DELETE CASCADE,
  file_id int NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY (job_id,file_id)
);

ALTER TABLE items ADD COLUMN IF NOT EXISTS barcode text;
CREATE UNIQUE INDEX IF NOT EXISTS ix_items_barcode ON items(lower(barcode)) WHERE barcode IS NOT NULL;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS evidence_file_id int REFERENCES files(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS inventory_evidence (
  file_id int PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_version int NOT NULL,
  keys jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS push_deliveries (
  id bigserial PRIMARY KEY,
  endpoint text NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  attempts int NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);

ALTER TABLE files ADD COLUMN IF NOT EXISTS generated_document boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS handover_packages (
  id serial PRIMARY KEY,
  property_id int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  handover_date date NOT NULL,
  snapshot jsonb NOT NULL,
  draft_file_id int REFERENCES files(id) ON DELETE SET NULL,
  draft_hash text,
  warranty_file_id int REFERENCES files(id) ON DELETE SET NULL,
  signed_file_id int REFERENCES files(id) ON DELETE SET NULL,
  signed_at timestamptz,
  signature_mode text CHECK (signature_mode IN ('sms','demo')),
  signature_phone_tail text,
  signature_message_id text,
  superseded_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_current_handover ON handover_packages(property_id) WHERE superseded_at IS NULL;

CREATE TABLE IF NOT EXISTS act_sms_challenges (
  package_id int PRIMARY KEY REFERENCES handover_packages(id) ON DELETE CASCADE,
  nonce uuid NOT NULL UNIQUE,
  code_digest text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  sent_at timestamptz,
  provider_message_id text,
  mode text NOT NULL CHECK (mode IN ('sms','demo'))
);

CREATE TABLE IF NOT EXISTS shifts (              -- табель рабочего времени с геопозицией
  id           serial PRIMARY KEY,
  user_id      int NOT NULL REFERENCES users(id),
  property_id  int NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  start_lat numeric(9,6), start_lng numeric(9,6), end_lat numeric(9,6), end_lng numeric(9,6),
  start_dist_m int, end_dist_m int
);
CREATE INDEX IF NOT EXISTS ix_shifts_user ON shifts(user_id, started_at);
ALTER TABLE shifts ADD COLUMN IF NOT EXISTS target_lat numeric(9,6);
ALTER TABLE shifts ADD COLUMN IF NOT EXISTS target_lng numeric(9,6);

ALTER TABLE shifts ADD COLUMN IF NOT EXISTS hourly_rate_at_start numeric(10,2);
CREATE TABLE IF NOT EXISTS employee_rate_history (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  effective_at timestamptz NOT NULL,
  hourly_rate numeric(10,2),
  PRIMARY KEY (user_id,effective_at)
);
INSERT INTO employee_rate_history(user_id,effective_at,hourly_rate)
SELECT id,'-infinity',hourly_rate FROM users ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION record_employee_rate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO employee_rate_history VALUES(NEW.id,'-infinity',NEW.hourly_rate);
  ELSIF OLD.hourly_rate IS DISTINCT FROM NEW.hourly_rate THEN
    INSERT INTO employee_rate_history VALUES(NEW.id,clock_timestamp(),NEW.hourly_rate);
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS employee_rate_changed ON users;
CREATE TRIGGER employee_rate_changed AFTER INSERT OR UPDATE OF hourly_rate ON users
FOR EACH ROW EXECUTE FUNCTION record_employee_rate();
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS unit_cost_at_writeoff numeric(12,2);

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS property_id int REFERENCES properties(id) ON DELETE SET NULL;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS created_on date;
ALTER TABLE purchase_orders ALTER COLUMN created_on SET DEFAULT current_date;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS delivery_due date;

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id serial PRIMARY KEY, order_id int NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id int NOT NULL REFERENCES items(id), quantity numeric(12,2) NOT NULL, unit_price numeric(12,2) NOT NULL
);

ALTER TABLE claims ADD COLUMN IF NOT EXISTS reaction_ms bigint;
ALTER TABLE claims ADD COLUMN IF NOT EXISTS assignee_id int REFERENCES users(id);

ALTER TABLE items ADD COLUMN IF NOT EXISTS stocked boolean NOT NULL DEFAULT false;
ALTER TABLE items ADD COLUMN IF NOT EXISTS catalogued boolean NOT NULL DEFAULT false;
UPDATE items SET stocked=true, catalogued=true WHERE id BETWEEN 1 AND 8 AND NOT stocked;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS phase text CHECK (phase IN ('rough','finish'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS warranty_years int;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS material_norms jsonb;
CREATE SEQUENCE IF NOT EXISTS catalog_item_seq START 1000000;
CREATE TABLE IF NOT EXISTS catalog_photos (
  item_id int PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  data bytea NOT NULL
);
CREATE TABLE IF NOT EXISTS project_templates (
  id int GENERATED BY DEFAULT AS IDENTITY (START WITH 2) PRIMARY KEY,
  name text NOT NULL,
  stages jsonb NOT NULL,
  lines jsonb NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_project_templates_name ON project_templates(lower(name));

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS subcontractor text;
CREATE SEQUENCE IF NOT EXISTS project_task_seq START 1000000;
SELECT setval('project_task_seq',GREATEST((SELECT last_value FROM project_task_seq),COALESCE((SELECT max(id) FROM tasks),0)));
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS has_lines_snapshot boolean NOT NULL DEFAULT false;
ALTER TABLE estimate_lines ADD COLUMN IF NOT EXISTS lineage uuid;
ALTER TABLE estimate_lines ALTER COLUMN lineage SET DEFAULT gen_random_uuid();
ALTER TABLE estimate_lines ADD COLUMN IF NOT EXISTS stage_label text;
UPDATE estimate_lines l SET lineage=gen_random_uuid()
  FROM estimates e WHERE e.id=l.estimate_id AND e.status='active' AND l.lineage IS NULL;
CREATE SEQUENCE IF NOT EXISTS estimate_seq START 10000;
CREATE SEQUENCE IF NOT EXISTS estimate_line_seq START 1000000;
CREATE SEQUENCE IF NOT EXISTS po_seq START 2000;
