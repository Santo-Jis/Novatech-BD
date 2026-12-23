ALTER TABLE expenses   ADD COLUMN IF NOT EXISTS due_date DATE;        -- বিলের শেষ তারিখ (খালি = খরচের তারিখ)
ALTER TABLE gl_persons ADD COLUMN IF NOT EXISTS loan_due_date DATE;   -- ধার ফেরতের তারিখ
