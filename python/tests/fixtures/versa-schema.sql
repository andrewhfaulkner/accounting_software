CREATE INDEX idx_activities_deal ON activities(deal_id);

CREATE INDEX idx_contracts_customer ON contracts(customer_id);

CREATE INDEX idx_contracts_deal ON contracts(deal_id);

CREATE INDEX idx_contracts_status ON contracts(status);

CREATE INDEX idx_customer_accounts_account_number ON customer_accounts(account_number);

CREATE UNIQUE INDEX idx_customers_account_number
          ON customers(account_number)
          WHERE deleted_at IS NULL;

CREATE INDEX idx_customers_deleted_at ON customers(deleted_at);

CREATE UNIQUE INDEX idx_customers_external_crm
          ON customers(external_crm_id)
          WHERE external_crm_id <> '' AND deleted_at IS NULL;

CREATE INDEX idx_customers_normalized_name ON customers(normalized_name);

CREATE INDEX idx_deals_customer ON deals(customer_id);

CREATE INDEX idx_deals_customer_id ON deals(customer_id);

CREATE INDEX idx_deals_stage ON deals(stage);

CREATE INDEX idx_engagements_customer ON engagements(customer_id);

CREATE INDEX idx_expenses_date ON expenses(date);

CREATE INDEX idx_expenses_vendor_id ON expenses(vendor_id);

CREATE INDEX idx_invoices_customer_id ON invoices(customer_id);

CREATE INDEX idx_invoices_issue_date ON invoices(issue_date);

CREATE INDEX idx_invoices_status ON invoices(status);

CREATE INDEX idx_journal_entries_entry_date ON journal_entries(entry_date);

CREATE INDEX idx_journal_lines_entry_id ON journal_lines(entry_id);

CREATE INDEX idx_quotes_deal ON quotes(deal_id);

CREATE INDEX idx_time_customer ON time_entries(customer_id);

CREATE INDEX idx_time_engagement ON time_entries(engagement_id);

CREATE INDEX idx_time_entries_customer_id ON time_entries(customer_id);

CREATE INDEX idx_time_entries_task ON time_entries(task_id);

CREATE INDEX idx_time_entries_work_date ON time_entries(work_date);

CREATE TABLE accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          account_type TEXT NOT NULL,
          tax_mapping TEXT NOT NULL DEFAULT '',
          parent_id INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

CREATE TABLE activities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER,
          contact_id INTEGER,
          deal_id INTEGER,
          activity_type TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          due_date TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          owner TEXT NOT NULL DEFAULT '',
          completed_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

CREATE TABLE audit_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          action TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

CREATE TABLE backup_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          last_local_backup_at TEXT,
          last_local_backup_path TEXT,
          remote_enabled INTEGER NOT NULL DEFAULT 0,
          remote_kind TEXT NOT NULL DEFAULT '',
          remote_target TEXT NOT NULL DEFAULT '',
          remote_last_success_at TEXT,
          remote_last_error TEXT NOT NULL DEFAULT ''
        , azure_tenant TEXT NOT NULL DEFAULT '', azure_client_id TEXT NOT NULL DEFAULT '', azure_storage_account TEXT NOT NULL DEFAULT '', azure_container TEXT NOT NULL DEFAULT '', azure_backup_enabled INTEGER NOT NULL DEFAULT 0, azure_last_success_at TEXT, azure_last_error TEXT NOT NULL DEFAULT '', personal_url TEXT NOT NULL DEFAULT '', personal_enabled INTEGER NOT NULL DEFAULT 0, personal_last_success_at TEXT, personal_last_error TEXT NOT NULL DEFAULT '', last_backup_target TEXT NOT NULL DEFAULT '');

CREATE TABLE compliance_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tax_year INTEGER NOT NULL,
          item_key TEXT NOT NULL,
          title TEXT NOT NULL,
          authority TEXT NOT NULL,
          due_date TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          completed_at TEXT,
          UNIQUE(tax_year, item_key)
        );

CREATE TABLE contract_reminders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          contract_id INTEGER NOT NULL,
          window_days INTEGER NOT NULL,
          fired_on TEXT NOT NULL,
          acknowledged_at TEXT,
          UNIQUE(contract_id, window_days),
          FOREIGN KEY (contract_id) REFERENCES contracts(id)
        );

CREATE TABLE contracts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          deal_id INTEGER,
          type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          effective_date TEXT,
          end_date TEXT,
          renewal_date TEXT,
          notice_period_days INTEGER NOT NULL DEFAULT 30,
          auto_renew INTEGER NOT NULL DEFAULT 0,
          value REAL NOT NULL DEFAULT 0,
          payment_terms TEXT NOT NULL DEFAULT '',
          document_path TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE customer_accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          account_number TEXT NOT NULL DEFAULT '',
          account_type TEXT NOT NULL DEFAULT 'billing',
          payment_method TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE customer_contacts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          is_primary INTEGER NOT NULL DEFAULT 0,
          is_billing INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT, source TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', external_crm_id TEXT NOT NULL DEFAULT '',
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE customers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          contact TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        , phone TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', billing_email TEXT NOT NULL DEFAULT '', billing_address_line1 TEXT NOT NULL DEFAULT '', billing_address_line2 TEXT NOT NULL DEFAULT '', billing_city TEXT NOT NULL DEFAULT '', billing_state TEXT NOT NULL DEFAULT '', billing_postal_code TEXT NOT NULL DEFAULT '', shipping_address_line1 TEXT NOT NULL DEFAULT '', shipping_address_line2 TEXT NOT NULL DEFAULT '', shipping_city TEXT NOT NULL DEFAULT '', shipping_state TEXT NOT NULL DEFAULT '', shipping_postal_code TEXT NOT NULL DEFAULT '', account_number TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0, tax_id TEXT NOT NULL DEFAULT '', tax_exempt INTEGER NOT NULL DEFAULT 0, industry TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', external_crm_id TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', normalized_name TEXT NOT NULL DEFAULT '');

CREATE TABLE deals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          contact_id INTEGER,
          name TEXT NOT NULL,
          stage TEXT NOT NULL DEFAULT 'lead',
          estimated_value REAL NOT NULL DEFAULT 0,
          probability INTEGER NOT NULL DEFAULT 10,
          expected_close TEXT,
          owner TEXT NOT NULL DEFAULT '',
          loss_reason TEXT NOT NULL DEFAULT '',
          next_action TEXT NOT NULL DEFAULT '',
          next_action_date TEXT,
          notes TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '',
          external_crm_id TEXT NOT NULL DEFAULT '',
          quote_id INTEGER,
          invoice_id INTEGER,
          accounting_status TEXT NOT NULL DEFAULT '',
          won_at TEXT,
          lost_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE engagement_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          engagement_id INTEGER NOT NULL,
          customer_id INTEGER NOT NULL,
          description TEXT NOT NULL,
          assignee TEXT NOT NULL DEFAULT '',
          estimated_hours REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'open',
          billable INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (engagement_id) REFERENCES engagements(id),
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE engagements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          deal_id INTEGER,
          quote_id INTEGER,
          name TEXT NOT NULL,
          engagement_type TEXT NOT NULL DEFAULT 'fixed_fee',
          status TEXT NOT NULL DEFAULT 'active',
          start_date TEXT,
          end_date TEXT,
          budget_hours REAL NOT NULL DEFAULT 0,
          budget_amount REAL NOT NULL DEFAULT 0,
          sow_reference TEXT NOT NULL DEFAULT '',
          bill_rate REAL NOT NULL DEFAULT 0,
          next_action TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          monthly_amount REAL NOT NULL DEFAULT 0,
          included_hours REAL NOT NULL DEFAULT 0,
          scope_description TEXT NOT NULL DEFAULT '',
          billing_cadence TEXT NOT NULL DEFAULT 'monthly',
          renewal_date TEXT,
          alert_warn_pct REAL NOT NULL DEFAULT 75,
          alert_high_pct REAL NOT NULL DEFAULT 90,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE entity_profile (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          legal_name TEXT NOT NULL DEFAULT '',
          dba_name TEXT NOT NULL DEFAULT '',
          contact_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          website TEXT NOT NULL DEFAULT '',
          address_line1 TEXT NOT NULL DEFAULT '',
          address_line2 TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          state TEXT NOT NULL DEFAULT 'TX',
          postal_code TEXT NOT NULL DEFAULT '',
          country TEXT NOT NULL DEFAULT 'US',
          ein TEXT NOT NULL DEFAULT '',
          texas_taxpayer_number TEXT NOT NULL DEFAULT '',
          entity_type TEXT NOT NULL DEFAULT 'smllc_disregarded',
          tax_year INTEGER NOT NULL,
          has_employees INTEGER NOT NULL DEFAULT 0,
          sells_taxable_items INTEGER NOT NULL DEFAULT 0,
          default_sales_tax_rate REAL NOT NULL DEFAULT 0.0625,
          has_ein INTEGER NOT NULL DEFAULT 0,
          setup_complete INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        , logo_mime TEXT NOT NULL DEFAULT '', logo_base64 TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT 'Net 30', payment_instructions TEXT NOT NULL DEFAULT '', thank_you_message TEXT NOT NULL DEFAULT 'Thank you for your business.');

CREATE TABLE expenses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          amount REAL NOT NULL,
          date TEXT NOT NULL,
          account_id INTEGER,
          vendor_id INTEGER,
          category TEXT NOT NULL DEFAULT 'General',
          notes TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT, customer_id INTEGER, deal_id INTEGER, engagement_id INTEGER, pass_through INTEGER NOT NULL DEFAULT 0, markup_percent REAL NOT NULL DEFAULT 0, rebilled_invoice_id INTEGER,
          FOREIGN KEY (account_id) REFERENCES accounts(id),
          FOREIGN KEY (vendor_id) REFERENCES vendors(id)
        );

CREATE TABLE invoice_documents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id INTEGER NOT NULL,
          kind TEXT NOT NULL DEFAULT 'preview',
          file_name TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          byte_length INTEGER NOT NULL DEFAULT 0,
          journal_entry_id INTEGER,
          render_json TEXT NOT NULL DEFAULT '',
          generated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (invoice_id) REFERENCES invoices(id)
        );

CREATE TABLE invoice_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id INTEGER NOT NULL,
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0, product_id INTEGER, taxable INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY (invoice_id) REFERENCES invoices(id)
        );

CREATE TABLE invoices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER,
          customer_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          issue_date TEXT NOT NULL,
          due_date TEXT,
          notes TEXT NOT NULL DEFAULT '',
          taxable INTEGER NOT NULL DEFAULT 0,
          sales_tax_rate REAL NOT NULL DEFAULT 0,
          sales_tax_amount REAL NOT NULL DEFAULT 0,
          subtotal REAL NOT NULL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          revenue_account_id INTEGER,
          journal_entry_id INTEGER,
          payment_journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT, po_number TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT '', deal_id INTEGER, quote_id INTEGER, discount_amount REAL NOT NULL DEFAULT 0, taxable_subtotal REAL NOT NULL DEFAULT 0, nontaxable_subtotal REAL NOT NULL DEFAULT 0, exemption_note TEXT NOT NULL DEFAULT '', late_fee_terms TEXT NOT NULL DEFAULT '', service_date TEXT NOT NULL DEFAULT '', engagement_id INTEGER, work_source TEXT NOT NULL DEFAULT '', suppress_journal INTEGER NOT NULL DEFAULT 0, defer_on_post INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE journal_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_date TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

CREATE TABLE journal_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id INTEGER NOT NULL,
          account_id INTEGER NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          debit REAL NOT NULL DEFAULT 0,
          credit REAL NOT NULL DEFAULT 0,
          FOREIGN KEY (entry_id) REFERENCES journal_entries(id),
          FOREIGN KEY (account_id) REFERENCES accounts(id)
        );

CREATE TABLE linked_databases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_backup_at TEXT,
          db_url TEXT NOT NULL DEFAULT '',
          port INTEGER,
          connector TEXT NOT NULL DEFAULT '',
          azure_driver TEXT NOT NULL DEFAULT '',
          azure_database TEXT NOT NULL DEFAULT '',
          azure_connected_at TEXT,
          azure_last_error TEXT NOT NULL DEFAULT ''
        );

CREATE TABLE products (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          default_price REAL NOT NULL DEFAULT 0,
          taxable INTEGER NOT NULL DEFAULT 0,
          income_account_id INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

CREATE TABLE quote_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          quote_id INTEGER NOT NULL,
          product_id INTEGER,
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0,
          taxable INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (quote_id) REFERENCES quotes(id)
        );

CREATE TABLE quotes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          deal_id INTEGER,
          customer_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          issue_date TEXT NOT NULL,
          valid_until TEXT,
          notes TEXT NOT NULL DEFAULT '',
          taxable INTEGER NOT NULL DEFAULT 0,
          sales_tax_rate REAL NOT NULL DEFAULT 0,
          sales_tax_amount REAL NOT NULL DEFAULT 0,
          subtotal REAL NOT NULL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          invoice_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );

CREATE TABLE retainer_receipts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          receipt_date TEXT NOT NULL,
          amount REAL NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );

CREATE TABLE retainer_recognitions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          invoice_id INTEGER,
          recognition_date TEXT NOT NULL,
          amount REAL NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );

CREATE TABLE schema_migrations (
             version INTEGER PRIMARY KEY,
             name TEXT NOT NULL,
             applied_at TEXT NOT NULL DEFAULT (datetime('now'))
           );

CREATE TABLE sqlite_sequence(name,seq);

CREATE TABLE team_members (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT '',
          bill_rate REAL NOT NULL DEFAULT 0,
          cost_rate REAL NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

CREATE TABLE time_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          task_id INTEGER,
          member_id INTEGER,
          member_name TEXT NOT NULL DEFAULT '',
          work_date TEXT NOT NULL,
          hours REAL NOT NULL DEFAULT 0,
          description TEXT NOT NULL DEFAULT '',
          billable INTEGER NOT NULL DEFAULT 1,
          bill_rate REAL NOT NULL DEFAULT 0,
          cost_rate REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'draft',
          invoice_id INTEGER,
          timer_started_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );

CREATE TABLE vendors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          contact TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          tin_on_file INTEGER NOT NULL DEFAULT 0,
          is_1099 INTEGER NOT NULL DEFAULT 1,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );

CREATE TABLE work_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          account_id INTEGER,
          work_date TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          hours REAL,
          amount REAL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (account_id) REFERENCES accounts(id)
        );
