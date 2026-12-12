use super::{
    currency_dimensions as dims, currency_revaluation as plan,
    currency_revaluation_batches as managed, currency_valuation_sources as book, vouchers,
};
use crate::db::Database;
use tauri::Manager;

fn selections(customer: &str, project: &str) -> Vec<dims::Selection> {
    vec![
        dims::Selection {
            auxiliary_category_id: "customer".into(),
            auxiliary_item_id: customer.into(),
        },
        dims::Selection {
            auxiliary_category_id: "project".into(),
            auxiliary_item_id: project.into(),
        },
    ]
}
async fn fixture(loan: bool, rate: f64) -> (Database, std::path::PathBuf) {
    let (db, path) = super::currency_valuation_tests::joint_database().await;
    for sql in [
        "UPDATE accounting_periods SET status='open',initial_balances_finalized_at=NULL WHERE id='opening'",
        "UPDATE vouchers SET is_deleted=1 WHERE id='draft'",
        "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('eur-native','a','EUR','欧元',99,0)",
        "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('fx-eur','fx','a','eur-native',5,41.9)",
        "UPDATE initial_balances SET opening_debit=113.15 WHERE id='initial'",
        "INSERT INTO initial_balances(id,period_id,account_code,opening_credit) VALUES('initial-loan','opening','2001',113.15)",
        "UPDATE account_balances SET opening_debit=113.15,closing_debit=127.15 WHERE id='opening-bank'",
        "UPDATE account_balances SET opening_debit=127.15,closing_debit=116.65 WHERE id='bank'",
        "UPDATE account_balances SET opening_credit=113.15,closing_credit=127.15 WHERE id='opening-loan'",
        "UPDATE account_balances SET opening_credit=127.15,closing_credit=116.65 WHERE id='loan'",
        "UPDATE auxiliary_opening_allocations SET opening_debit=45.5 WHERE id IN ('aca','apa')",
        "UPDATE auxiliary_opening_allocations SET opening_debit=67.65 WHERE id IN ('acb','apb')",
        "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,has_auxiliary) VALUES('a','6603','汇兑损益','expense','debit',1),('a','3103','本年利润','equity','credit',0)",
        "INSERT INTO auxiliary_categories(id,company_id,code,name) VALUES('dept','a','DEP','部门')",
        "INSERT INTO auxiliary_items(id,company_id,category_id,code,name) VALUES('fin','a','dept','FIN','财务部')",
        "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('pl-dept','a','6603','dept',1)",
        "INSERT INTO settlement_rules(id,company_id,name,rule_type,target_account_code,voucher_word_id,is_enabled) VALUES('pl','a','本年损益结转','profit_loss','3103','word',1)",
        "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('next','a',2027,1,'2027-01-01','2027-01-31')",
        "INSERT INTO account_balances(id,period_id,account_code,opening_debit,closing_debit) VALUES('next-bank','next','1002',116.65,116.65)",
        "INSERT INTO account_balances(id,period_id,account_code,opening_credit,closing_credit) VALUES('next-loan','next','2001',116.65,116.65)",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    sqlx::query("INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES('eur-quote','a','current','eur-native',?,'2026-12-31','独立欧元期末报价',1,'original','original','报价人')").bind(rate).execute(db.pool()).await.unwrap();
    if loan {
        for sql in [
            "UPDATE account_codes SET has_auxiliary=1 WHERE company_id='a' AND code='2001'",
            "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('loan-c','a','2001','customer',1),('loan-p','a','2001','project',1)",
            "INSERT INTO auxiliary_opening_sets(id,company_id,period_id,account_code,category_id,updated_by) VALUES('loan-c','a','opening','2001','customer','原登记人'),('loan-p','a','opening','2001','project','原登记人')",
            "INSERT INTO auxiliary_opening_allocations(id,set_id,company_id,item_id,opening_credit) VALUES('lca','loan-c','a','ca',45.5),('lcb','loan-c','a','cb',67.65),('lpa','loan-p','a','pa',45.5),('lpb','loan-p','a','pb',67.65)",
            "INSERT INTO currency_opening_sets(id,company_id,period_id,account_code,base_currency_id,base_currency_balance,source,version,created_at,updated_at,updated_by) VALUES('fx-loan','a','opening','2001','cny',0,'外币借款原账簿',1,'original','original','原登记人')",
            "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('loan-usd','fx-loan','a','usd',-10,-71.25),('loan-eur','fx-loan','a','eur-native',-5,-41.9)",
            "INSERT INTO currency_account_policies(id,company_id,period_id,account_code,classification,treatment,opening_mode,balance_start_period_id,source,version,created_at,updated_at,updated_by) VALUES('loan-policy','a','opening','2001','monetary','profit_loss','registered','opening','外币借款合同',1,'original','original','政策复核员')",
            "UPDATE voucher_entries SET currency_id='usd',exchange_rate=7,original_amount=CASE voucher_id WHEN 'prior' THEN 2 WHEN 'current' THEN 1 ELSE -0.5 END WHERE id IN ('other-prior','other-current','other-red')",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        for (entry, c, p) in [
            ("other-prior", "ca", "pa"),
            ("other-current", "cb", "pb"),
            ("other-red", "ca", "pa"),
        ] {
            for (category, item) in [("customer", c), ("project", p)] {
                sqlx::query("INSERT INTO voucher_entry_auxiliaries(id,entry_id,auxiliary_category_id,auxiliary_item_id) VALUES(?,?,?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(entry).bind(category).bind(item).execute(db.pool()).await.unwrap();
            }
        }
    }
    for code in if loan {
        vec!["1002", "2001"]
    } else {
        vec!["1002"]
    } {
        let ctx = {
            let mut c = db.pool().acquire().await.unwrap();
            dims::read_on(&mut c, "a", "opening", code).await.unwrap()
        };
        let sign = if code == "1002" { 1.0 } else { -1.0 };
        let cells = [
            ("usd", 4.0, 28.5, "ca", "pa"),
            ("usd", 6.0, 42.75, "cb", "pb"),
            ("eur-native", 2.0, 17.0, "ca", "pa"),
            ("eur-native", 3.0, 24.9, "cb", "pb"),
        ]
        .into_iter()
        .map(|(currency, original, base, c, p)| dims::CellInput {
            currency_id: currency.into(),
            original_balance: sign * original,
            base_balance: sign * base,
            auxiliary_items: selections(c, p),
        })
        .collect();
        dims::save(
            db.pool(),
            dims::SaveInput {
                company_id: "a".into(),
                period_id: "opening".into(),
                account_code: code.into(),
                source_note: "联合辅助币种原账簿".into(),
                zero_currencies: vec!["cny".into()],
                cells,
                expected_source: ctx.source,
                expected_items: ctx.items,
                expected_definition: ctx.definition,
                expected_finalized_at: ctx.finalized_at,
            },
            "实际期初复核人",
        )
        .await
        .unwrap();
    }
    sqlx::query("UPDATE accounting_periods SET status='closed',initial_balances_finalized_at='confirmed' WHERE id='opening'").execute(db.pool()).await.unwrap();
    (db, path)
}
async fn context(db: &Database) -> managed::Context {
    let mut c = db.pool().acquire().await.unwrap();
    managed::context_on(&mut c, "a", "current").await.unwrap()
}
async fn detail(db: &Database, id: &str) -> managed::Detail {
    let mut c = db.pool().acquire().await.unwrap();
    managed::detail_on(&mut c, "a", id).await.unwrap()
}
async fn request(db: &Database) -> managed::CreateInput {
    let mut input = super::currency_revaluation_tests::input(db).await;
    input.offset_auxiliary_items = vec![dims::Selection {
        auxiliary_category_id: "dept".into(),
        auxiliary_item_id: "fin".into(),
    }];
    let p = {
        let mut c = db.pool().acquire().await.unwrap();
        plan::read_preview(&mut c, input).await.unwrap()
    };
    managed::CreateInput {
        company_id: "a".into(),
        period_id: "current".into(),
        expected_preview: p,
    }
}
async fn original_rows(db: &Database) -> serde_json::Value {
    let journals: Vec<crate::db::Voucher> =
        sqlx::query_as("SELECT * FROM vouchers WHERE id IN ('prior','current','red') ORDER BY id")
            .fetch_all(db.pool())
            .await
            .unwrap();
    let entries: Vec<crate::db::VoucherEntry> = sqlx::query_as(
        "SELECT * FROM voucher_entries WHERE voucher_id IN ('prior','current','red') ORDER BY id",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    serde_json::json!([journals, entries])
}
fn verify_positions(
    before: &book::ValuationContext,
    after: &book::ValuationContext,
    adjusted: bool,
) {
    assert_eq!(before.positions.len(), after.positions.len());
    for original in &before.positions {
        let actual = after
            .positions
            .iter()
            .find(|r| r.key == original.key)
            .unwrap();
        assert_eq!(actual.original_balance, original.original_balance);
        assert_eq!(
            actual.base_balance,
            if adjusted {
                original.adjusted_balance.unwrap_or(original.base_balance)
            } else {
                original.base_balance
            }
        );
        if actual.status != "base" {
            assert_eq!(
                actual.difference,
                if adjusted {
                    Some(0.0)
                } else {
                    original.difference
                }
            );
        }
    }
}

#[tokio::test]
async fn joint_revaluation_settlement_retains_offset_auxiliary() {
    let (db, path) = fixture(false, 8.0).await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let created = managed::create_draft(db.pool(), request(&db).await, "实际创建人")
        .await
        .unwrap();
    vouchers::approve_voucher(
        created.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let preview = super::settlement::preview_settlement_rule(
        "pl".into(),
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let source = serde_json::to_value(&preview.entries[0]).unwrap();
    assert_eq!(source["auxiliaryItems"][0]["auxiliary_item_id"], "fin");
    let draft = super::settlement::create_settlement_voucher_draft(
        "pl".into(),
        "a".into(),
        "current".into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let links:Vec<(String,String)>=sqlx::query_as("SELECT vea.auxiliary_category_id,vea.auxiliary_item_id FROM voucher_entry_auxiliaries vea JOIN voucher_entries ve ON ve.id=vea.entry_id WHERE ve.voucher_id=? AND ve.account_code='6603'").bind(&draft.id).fetch_all(db.pool()).await.unwrap();
    assert_eq!(links, vec![("dept".into(), "fin".into())]);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn joint_managed_approval_rolls_back_a_valid_but_wrong_project() {
    let (db, path) = fixture(false, 8.0).await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let created = managed::create_draft(db.pool(), request(&db).await, "实际创建人")
        .await
        .unwrap();
    let before = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("a")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    sqlx::query("CREATE TRIGGER swap_managed_project AFTER UPDATE ON currency_revaluation_batches WHEN NEW.state='approved' BEGIN UPDATE voucher_entry_auxiliaries SET auxiliary_item_id=CASE auxiliary_item_id WHEN 'pa' THEN 'pb' ELSE 'pa' END WHERE auxiliary_category_id='project' AND entry_id IN(SELECT id FROM voucher_entries WHERE voucher_id=NEW.voucher_id AND line_num=1); END").execute(db.pool()).await.unwrap();
    let result = vouchers::approve_voucher(
        created.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await;
    assert!(result.is_err());
    let after = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("a")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    assert_eq!(before, after);
    assert_eq!(detail(&db, &created.batch.id).await.batch.state, "draft");
    sqlx::query("DROP TRIGGER swap_managed_project")
        .execute(db.pool())
        .await
        .unwrap();
    vouchers::approve_voucher(
        created.batch.voucher_id,
        "a".into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(detail(&db, &created.batch.id).await.batch.state, "approved");
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn joint_settlement_preserves_opposite_combinations_and_rolls_back_missing_auxiliary() {
    let (db, path) = fixture(false, 8.0).await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    for sql in [
        "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('pl-project','a','6603','project',1)",
        "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES('source-pl','a','current','word','记-独立损益',91,'2026-12-31','approved',0.29,0.29)",
        "INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES('source-debit','source-pl',1,'6603','汇兑损益','debit',0.29),('source-credit','source-pl',2,'6603','汇兑损益','credit',0.29)",
        "INSERT INTO voucher_entry_auxiliaries(id,entry_id,auxiliary_category_id,auxiliary_item_id) VALUES('pd','source-debit','dept','fin'),('pp','source-debit','project','pa'),('cd','source-credit','dept','fin'),('cp','source-credit','project','pb')",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let preview = super::settlement::preview_settlement_rule(
        "pl".into(),
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(preview.entries.len(), 2);
    assert_eq!(preview.total_debit, 0.29);
    assert_eq!(preview.total_credit, 0.29);
    assert_eq!(preview.entries[0].auxiliary_items.len(), 2);
    assert!(preview.entries[0].auxiliary_label.contains("项目"));
    sqlx::query("CREATE TRIGGER remove_settlement_aux AFTER INSERT ON voucher_logs WHEN NEW.operation_type='settlement_create' BEGIN DELETE FROM voucher_entry_auxiliaries WHERE entry_id IN(SELECT id FROM voucher_entries WHERE voucher_id=NEW.voucher_id); END").execute(db.pool()).await.unwrap();
    let result = super::settlement::create_settlement_voucher_draft(
        "pl".into(),
        "a".into(),
        "current".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await;
    assert!(result.unwrap_err().contains("回读"));
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM vouchers WHERE settlement_rule_id='pl'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(count, 0);
    sqlx::query("DROP TRIGGER remove_settlement_aux")
        .execute(db.pool())
        .await
        .unwrap();
    let saved = super::settlement::create_settlement_voucher_draft(
        "pl".into(),
        "a".into(),
        "current".into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM voucher_entry_auxiliaries a JOIN voucher_entries e ON e.id=a.entry_id WHERE e.voucher_id=?").bind(saved.id).fetch_one(db.pool()).await.unwrap();
    assert_eq!(count, 4);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn managed_joint_revaluation_full_lifecycle() {
    for (loan, rate, gross) in [(false, 8.0, 2.75), (false, 8.21, 1.7), (true, 8.0, 5.5)] {
        let (db, path) = fixture(loan, rate).await;
        let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
        let before = context(&db).await;
        let originals = original_rows(&db).await;
        let other = {
            let mut c = db.pool().acquire().await.unwrap();
            super::currency_revaluation_guard::Scope::all("b")
                .fingerprint(&mut c)
                .await
                .unwrap()
        };
        let expected = request(&db).await;
        assert_eq!(expected.expected_preview.total_debit, gross);
        assert_eq!(
            expected.expected_preview.positions.len(),
            if loan { 8 } else { 4 }
        );
        let created = managed::create_draft(db.pool(), expected, "实际创建人")
            .await
            .unwrap();
        let draft_context = context(&db).await;
        assert_eq!(created.journal.entries.len(), if loan { 16 } else { 8 });
        assert_eq!(
            created.journal.auxiliary_rows.len(),
            if loan { 24 } else { 12 }
        );
        vouchers::approve_voucher(
            created.batch.voucher_id.clone(),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let approved = detail(&db, &created.batch.id).await;
        let approved_context = context(&db).await;
        verify_positions(
            before.book.as_ref().unwrap(),
            approved_context.book.as_ref().unwrap(),
            true,
        );
        let pl = {
            let mut tx = db.pool().begin().await.unwrap();
            super::settlement::ensure_settlement_rules_completed_in(&mut tx, "a", "current")
                .await
                .is_err()
        };
        let settlement = if pl {
            let d = super::settlement::create_settlement_voucher_draft(
                "pl".into(),
                "a".into(),
                "current".into(),
                token.clone(),
                app.state::<Database>(),
            )
            .await
            .unwrap();
            vouchers::approve_voucher(
                d.id.clone(),
                "a".into(),
                token.clone(),
                app.state::<Database>(),
            )
            .await
            .unwrap();
            Some(d.id)
        } else {
            None
        };
        let closed = super::periods::close_period_record(db.pool(), "current", "实际结账人")
            .await
            .unwrap();
        assert_eq!(closed.status, "closed");
        super::periods::reopen_period("current".into(), token.clone(), app.state::<Database>())
            .await
            .unwrap();
        if let Some(id) = settlement {
            vouchers::reverse_approve_voucher(
                id.clone(),
                "a".into(),
                token.clone(),
                app.state::<Database>(),
            )
            .await
            .unwrap();
            vouchers::delete_voucher(id, "a".into(), token.clone(), app.state::<Database>())
                .await
                .unwrap();
        }
        vouchers::reverse_approve_voucher(
            created.batch.voucher_id.clone(),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let undone = detail(&db, &created.batch.id).await;
        let undone_context = context(&db).await;
        verify_positions(
            before.book.as_ref().unwrap(),
            undone_context.book.as_ref().unwrap(),
            false,
        );
        vouchers::delete_voucher(
            created.batch.voucher_id.clone(),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let cancelled = detail(&db, &created.batch.id).await;
        let cancelled_context = context(&db).await;
        let second = managed::create_draft(db.pool(), request(&db).await, "实际创建人")
            .await
            .unwrap();
        let second_context = context(&db).await;
        vouchers::approve_voucher(
            second.batch.voucher_id.clone(),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let second_approved = detail(&db, &second.batch.id).await;
        let second_approved_context = context(&db).await;
        let red = vouchers::reverse_voucher(
            second.batch.voucher_id.clone(),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(red.total_debit, -gross);
        let reversed = detail(&db, &second.batch.id).await;
        let reversed_context = context(&db).await;
        verify_positions(
            before.book.as_ref().unwrap(),
            reversed_context.book.as_ref().unwrap(),
            false,
        );
        assert_eq!(originals, original_rows(&db).await);
        let current_other = {
            let mut c = db.pool().acquire().await.unwrap();
            super::currency_revaluation_guard::Scope::all("b")
                .fingerprint(&mut c)
                .await
                .unwrap()
        };
        assert_eq!(other, current_other);
        let next: f64 =
            sqlx::query_scalar("SELECT closing_debit FROM account_balances WHERE id='next-bank'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(next, 116.65);
        if !loan && rate == 8.0 {
            if let Ok(path) = std::env::var("JOINT_REVALUATION_UI_FIXTURE_PATH") {
                let logs:Vec<serde_json::Value>=sqlx::query_as::<_,(String,String,String,String,String,String)>("SELECT id,module_name,action,operator,detail,created_at FROM operation_audit_logs WHERE company_id='a' AND module_name='期末调汇' ORDER BY rowid").fetch_all(db.pool()).await.unwrap().into_iter().map(|(id,module_name,action,operator,detail,created_at)|serde_json::json!({"id":id,"company_id":"a","module_name":module_name,"action":action,"operator":operator,"created_at":created_at,"detail":detail})).collect();
                std::fs::write(path,serde_json::to_vec_pretty(&serde_json::json!({"before":before,"created":created,"draft_context":draft_context,"approved":approved,"approved_context":approved_context,"undone":undone,"undone_context":undone_context,"cancelled":cancelled,"cancelled_context":cancelled_context,"second":second,"second_context":second_context,"second_approved":second_approved,"second_approved_context":second_approved_context,"reversed":reversed,"reversed_context":reversed_context,"logs":logs})).unwrap()).unwrap();
            }
        }
        super::currency_valuation_tests::cleanup(db, path).await;
    }
}
