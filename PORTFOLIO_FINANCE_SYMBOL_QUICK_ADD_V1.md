# Finance Symbol Quick Add — V1

Reference: `Suksan-main-MyBookshelf-Single-Source-Sync-Fix (1).zip`

## Added
- Finance now has a **+ เพิ่มสินทรัพย์** flow.
- The user enters one symbol / fund code and reviews the resolved name and type before adding.
- Known Thai funds use the existing `FUND_MASTER` / `FundMaster` registry and NAV source.
- Exchange-listed stocks and ETFs are looked up through Yahoo Finance search metadata; market quotes continue through the existing MarketWatch / Google Finance pipeline.
- Thai fund-house code patterns not found in FundMaster may be staged as **NAV pending**. The app does not invent the official name, manager, or NAV.
- Adding an asset initially places it in Finance / Market Watch only.
- The asset detail view includes an explicit **เพิ่มเข้า My Portfolio** action. It opens the existing owner-selection flow; no Portfolio record is created until the user confirms.
- When a stock / ETF is explicitly added to a portfolio, its category metadata is preserved and its MarketWatch quote is bridged into the portfolio valuation NAV field.

## Important limitations
- Yahoo Finance lookup requires the user's browser/network to allow access to `query1.finance.yahoo.com`. If unavailable, unknown stock/ETF symbols are not auto-added.
- Thai mutual-fund coverage is limited to codes already present in the app's FundMaster or recognizable Thai fund-house code patterns. Unverified codes remain NAV-pending until official metadata/NAV is available from a supported source.
- Quote availability still depends on Google Finance supporting the exchange/symbol.
- Source checks performed: inline JavaScript syntax validation and ZIP integrity validation. No live Yahoo, Google Sheets, or mobile-device integration test was performed.
