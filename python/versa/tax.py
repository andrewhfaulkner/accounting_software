"""Tax calendar and compliance writes. Educational helpers only."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .company import get_entity_profile
from .db import current_year, money, query_all, query_one
from .reports import profit_and_loss
from .vendors import vendor_pay_totals

ENTITY_TYPES = {
    "smllc_disregarded": {
        "id": "smllc_disregarded",
        "label": "Single-member LLC (disregarded)",
        "taxMapping": "Schedule C",
        "ownerVsEmployee": "owner_draws",
    },
    "multi_partnership": {
        "id": "multi_partnership",
        "label": "Multi-member LLC (partnership)",
        "taxMapping": "Form 1065 / K-1",
        "ownerVsEmployee": "owner_draws",
    },
    "s_corp": {
        "id": "s_corp",
        "label": "LLC taxed as S-corporation",
        "taxMapping": "Form 1120-S / K-1 + W-2",
        "ownerVsEmployee": "salary_and_distributions",
    },
    "c_corp": {
        "id": "c_corp",
        "label": "LLC taxed as C-corporation",
        "taxMapping": "Form 1120",
        "ownerVsEmployee": "salary",
    },
}
FRANCHISE = {
    "noTaxDueThreshold": 2_650_000,
    "standardRate": 0.0075,
    "retailWholesaleRate": 0.00375,
    "ezRate": 0.00331,
    "ezRevenueCap": 20_000_000,
    "compensationDeductionLimit": 480_000,
}
SALES_TAX = {"stateRate": 0.0625, "combinedMax": 0.0825, "remoteNexusRevenue": 500_000}
SELF_EMPLOYMENT = {
    "netEarningsFactor": 0.9235,
    "socialSecurityRate": 0.124,
    "medicareRate": 0.029,
    "socialSecurityWageBase2026": 184_500,
}
ESTIMATED = {"oweThreshold": 1_000, "dueMonthDays": ["04-15", "06-15", "09-15", "01-15"]}
BPP_EXEMPTION = 125_000
UNEMPLOYMENT_WAGE_BASE = 9_000
FORM_1099_THRESHOLD = 600
QBI_MAX = 0.2


def books_revenue_expenses(conn: sqlite3.Connection, year: int) -> dict:
    pl = profit_and_loss(conn, year)
    return {
        "year": pl["year"],
        "revenue": pl["totalIncome"],
        "cogs": pl["totalCogs"],
        "expenses": pl["totalExpenses"],
        "netProfit": pl["netIncome"],
    }


def estimate_self_employment(net_profit: float) -> dict:
    net = float(net_profit or 0)
    if net <= 0:
        return {"applicable": True, "total": 0, "netEarnings": 0, "halfDeduction": 0, "notes": "No SE tax on zero/negative profit."}
    net_earnings = money(net * SELF_EMPLOYMENT["netEarningsFactor"])
    ss = money(min(net_earnings, SELF_EMPLOYMENT["socialSecurityWageBase2026"]) * SELF_EMPLOYMENT["socialSecurityRate"])
    medicare = money(net_earnings * SELF_EMPLOYMENT["medicareRate"])
    total = money(ss + medicare)
    return {
        "applicable": True,
        "netProfit": net,
        "netEarnings": net_earnings,
        "socialSecurity": ss,
        "medicare": medicare,
        "total": total,
        "halfDeduction": money(total / 2),
        "notes": "Schedule SE style estimate: profit × 92.35%, then 12.4% SS to wage base + 2.9% Medicare.",
    }


def franchise_calculator(revenue: float, cogs: float = 0, compensation: float = 0) -> dict:
    total_revenue = money(revenue)
    under = total_revenue < FRANCHISE["noTaxDueThreshold"]
    seventy = money(total_revenue * 0.7)
    minus_cogs = money(max(0, total_revenue - money(cogs)))
    capped_comp = min(money(compensation), FRANCHISE["compensationDeductionLimit"])
    minus_comp = money(max(0, total_revenue - capped_comp))
    taxable_margin = money(min(seventy, minus_cogs, minus_comp))
    ez_eligible = total_revenue <= FRANCHISE["ezRevenueCap"]
    return {
        "threshold": FRANCHISE["noTaxDueThreshold"],
        "totalRevenue": total_revenue,
        "underThreshold": under,
        "status": (
            "Under no-tax-due threshold — PIR/OIR still required; no franchise tax owed on this measure."
            if under
            else "At/above threshold — franchise tax may be due."
        ),
        "longForm": {
            "seventyPercent": seventy,
            "revenueMinusCogs": minus_cogs,
            "revenueMinusCompensation": minus_comp,
            "taxableMargin": taxable_margin,
            "taxAtStandard": money(taxable_margin * FRANCHISE["standardRate"]),
            "taxAtRetail": money(taxable_margin * FRANCHISE["retailWholesaleRate"]),
        },
        "ez": {
            "eligible": ez_eligible,
            "tax": None if under or not ez_eligible else money(total_revenue * FRANCHISE["ezRate"]),
            "rate": FRANCHISE["ezRate"],
        },
        "notes": "Illustrative only from books revenue/COGS/compensation. Comptroller total revenue and apportionment may differ. EZ disallows margin deductions/credits.",
    }


def build_compliance_defs(profile: dict, year: int, books: dict) -> list[dict]:
    entity = ENTITY_TYPES.get(profile.get("entity_type"), ENTITY_TYPES["smllc_disregarded"])
    defs = [
        {
            "item_key": "federal_return",
            "title": f"Federal income mapping ({entity['taxMapping']})",
            "authority": "Federal",
            "due_date": f"{year}-04-15"
            if profile.get("entity_type") in ("smllc_disregarded", "c_corp")
            else f"{year}-03-15",
            "notes": "Prepare tax-ready books for CPA/tax software. This app does not e-file returns.",
        },
        {
            "item_key": "tx_pir",
            "title": "Texas Public/Ownership Information Report",
            "authority": "Texas Comptroller",
            "due_date": f"{year + 1}-05-15",
            "notes": "Required even under the franchise no-tax-due threshold. Due May 15.",
        },
        {
            "item_key": "tx_franchise",
            "title": "Texas franchise tax report"
            if books["revenue"] >= FRANCHISE["noTaxDueThreshold"]
            else "Texas franchise threshold check / report",
            "authority": "Texas Comptroller",
            "due_date": f"{year + 1}-05-15",
            "notes": f"No-tax-due threshold ${FRANCHISE['noTaxDueThreshold']:,}.",
        },
        {
            "item_key": "tx_bpp",
            "title": "Business personal property rendition",
            "authority": "Local appraisal district",
            "due_date": f"{year}-04-15",
            "notes": f"${BPP_EXEMPTION:,} exemption per location (2026).",
        },
    ]
    if entity["ownerVsEmployee"] in ("owner_draws", "salary_and_distributions"):
        for index, month_day in enumerate(ESTIMATED["dueMonthDays"]):
            due_year = year + 1 if month_day.startswith("01-") else year
            defs.append(
                {
                    "item_key": f"est_{index + 1}",
                    "title": f"Federal estimated tax #{index + 1}",
                    "authority": "Federal",
                    "due_date": f"{due_year}-{month_day}",
                    "notes": f"Form 1040-ES style reminder if expected tax ≥ ${ESTIMATED['oweThreshold']}.",
                }
            )
    if profile.get("sells_taxable_items") is True or int(profile.get("sells_taxable_items") or 0) == 1:
        defs.append(
            {
                "item_key": "tx_sales_tax",
                "title": "Texas sales & use tax returns",
                "authority": "Texas Comptroller",
                "due_date": f"{year}-01-20",
                "notes": f"State 6.25%; combined max 8.25%. Nexus alert at ${SALES_TAX['remoteNexusRevenue']:,}. File even for zero periods.",
            }
        )
    if profile.get("has_employees") is True or int(profile.get("has_employees") or 0) == 1:
        for index, month_day in enumerate(["04-30", "07-31", "10-31", "01-31"]):
            due_year = year + 1 if month_day.startswith("01-") else year
            defs.append(
                {
                    "item_key": f"941_q{index + 1}",
                    "title": f"Form 941 support Q{index + 1}",
                    "authority": "Federal",
                    "due_date": f"{due_year}-{month_day}",
                    "notes": "Payroll data export support — not a full payroll engine.",
                }
            )
            defs.append(
                {
                    "item_key": f"twc_q{index + 1}",
                    "title": f"Texas UI / TWC Q{index + 1}",
                    "authority": "Texas Workforce Commission",
                    "due_date": f"{due_year}-{month_day}",
                    "notes": f"Wage base ${UNEMPLOYMENT_WAGE_BASE:,}; new-employer rate often 2.70%.",
                }
            )
        defs.append(
            {
                "item_key": "940",
                "title": "Form 940 (FUTA) support",
                "authority": "Federal",
                "due_date": f"{year + 1}-01-31",
                "notes": "Annual FUTA support from payroll wages.",
            }
        )
    return defs


def list_compliance_items(conn: sqlite3.Connection, tax_year: Any = None) -> list[dict]:
    year = int(tax_year or current_year())
    return query_all(conn, "SELECT * FROM compliance_items WHERE tax_year = ? ORDER BY due_date, id", (year,))


def sync_compliance_calendar(conn: sqlite3.Connection, tax_year: Any = None) -> list[dict]:
    year = int(tax_year or current_year())
    profile = get_entity_profile(conn)
    books = books_revenue_expenses(conn, year)
    defs = build_compliance_defs(profile, year, books)
    existing = {row["item_key"]: row for row in query_all(conn, "SELECT * FROM compliance_items WHERE tax_year = ?", (year,))}
    for item in defs:
        prior = existing.pop(item["item_key"], None)
        if prior:
            conn.execute(
                "UPDATE compliance_items SET title=?, authority=?, due_date=?, notes=? WHERE id=?",
                (item["title"], item["authority"], item["due_date"], item["notes"], prior["id"]),
            )
        else:
            conn.execute(
                """INSERT INTO compliance_items (tax_year, item_key, title, authority, due_date, notes, status)
                   VALUES (?, ?, ?, ?, ?, ?, 'open')""",
                (year, item["item_key"], item["title"], item["authority"], item["due_date"], item["notes"]),
            )
    for leftover in existing.values():
        if leftover.get("status") != "done":
            conn.execute("DELETE FROM compliance_items WHERE id = ?", (leftover["id"],))
    conn.commit()
    return list_compliance_items(conn, year)


def update_compliance_item(conn: sqlite3.Connection, item_id: int, status: str) -> dict:
    value = str(status or "open").lower()
    if value not in ("open", "done", "na"):
        raise ValueError("Invalid status")
    existing = query_one(conn, "SELECT * FROM compliance_items WHERE id = ?", (int(item_id),))
    if not existing:
        raise ValueError("Compliance item not found")
    conn.execute(
        """UPDATE compliance_items SET status=?, completed_at=CASE WHEN ?='done' THEN datetime('now') ELSE NULL END
           WHERE id=?""",
        (value, value, int(item_id)),
    )
    conn.commit()
    return query_one(conn, "SELECT * FROM compliance_items WHERE id = ?", (int(item_id),))


def sales_tax_summary(conn: sqlite3.Connection, year: Any = None) -> dict:
    y = int(year or current_year())
    row = query_one(
        conn,
        """SELECT COALESCE(SUM(taxable_subtotal),0) AS taxable_sales,
                  COALESCE(SUM(sales_tax_amount),0) AS tax_collected,
                  COUNT(*) AS invoice_count
           FROM invoices
           WHERE deleted_at IS NULL AND taxable = 1 AND status IN ('sent','paid')
             AND substr(issue_date,1,4)=?""",
        (str(y),),
    ) or {}
    profile = get_entity_profile(conn)
    revenue = books_revenue_expenses(conn, y)["revenue"]
    return {
        "year": y,
        "taxableSales": money(row.get("taxable_sales")),
        "taxCollected": money(row.get("tax_collected")),
        "invoiceCount": int(row.get("invoice_count") or 0),
        "defaultRate": profile.get("default_sales_tax_rate"),
        "stateRate": SALES_TAX["stateRate"],
        "combinedMax": SALES_TAX["combinedMax"],
        "nexusThreshold": SALES_TAX["remoteNexusRevenue"],
        "nexusAlert": revenue >= SALES_TAX["remoteNexusRevenue"],
        "notes": "Taxable sales are the tax base stored on each posted invoice (after discounts and non-taxable lines). Texas sales tax is stated separately on the invoice PDF. Confirm taxable-service classifications and local rates before filing.",
    }


def get_tax_accounting(conn: sqlite3.Connection, tax_year: Any = None) -> dict:
    year = int(tax_year or current_year())
    profile = get_entity_profile(conn)
    if int(profile.get("tax_year") or 0) != year:
        conn.execute("UPDATE entity_profile SET tax_year=?, updated_at=datetime('now') WHERE id=1", (year,))
        conn.commit()
        profile = get_entity_profile(conn)
    books = books_revenue_expenses(conn, year)
    calendar = sync_compliance_calendar(conn, year)
    entity = ENTITY_TYPES.get(profile.get("entity_type"), ENTITY_TYPES["smllc_disregarded"])
    se = (
        estimate_self_employment(books["netProfit"])
        if entity["ownerVsEmployee"] == "owner_draws"
        else {
            "applicable": False,
            "total": 0,
            "notes": "SE estimate applies to disregarded/partnership owners; S-corp uses wages/FICA instead.",
        }
    )
    return {
        "disclaimer": "Educational tax-accounting helpers for Texas LLCs. Not tax advice and not an e-file product. Verify with IRS/Comptroller/CPA.",
        "profile": get_entity_profile(conn),
        "books": books,
        "franchise": franchise_calculator(books["revenue"], books["cogs"], 0),
        "selfEmployment": se,
        "qbi": (
            {
                "maxIllustration": money(books["netProfit"] * QBI_MAX),
                "notes": "Upper-bound QBI illustration (20% × books net); limitations may apply.",
            }
            if books["netProfit"] > 0
            else {"maxIllustration": 0, "notes": "No QBI illustration without profit."}
        ),
        "salesTax": sales_tax_summary(conn, year),
        "form1099": vendor_pay_totals(conn, year),
        "calendar": calendar,
        "constants": {
            "franchiseThreshold": FRANCHISE["noTaxDueThreshold"],
            "salesTaxCombinedMax": SALES_TAX["combinedMax"],
            "bppExemption": BPP_EXEMPTION,
            "form1099Threshold": FORM_1099_THRESHOLD,
        },
    }
