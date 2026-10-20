/**
 * Document text.
 *
 * The fixture documents are filenames with sizes attached. For the agent to
 * read a document and cite what it read, something has to actually be in them.
 * Keyed by filename so every deal's rent roll has a rent roll in it.
 *
 * The numbers are internally consistent on purpose: the rent roll and the
 * offering memorandum disagree about NOI, which is the kind of thing a reviewer
 * should see the agent notice.
 */

export const DOC_CONTENT: Record<string, string> = {
  "Offering Memorandum.pdf": `OFFERING MEMORANDUM — CONFIDENTIAL

Asking price: $12,900,000
Stated net operating income (trailing twelve months): $864,300
Implied capitalization rate: 6.70%
Occupancy at offering: 94%

INVESTMENT HIGHLIGHTS
• Infill location with limited competing supply inside a three-mile radius.
• Weighted average lease term of 4.1 years across eleven tenants.
• Below-market in-place rents with mark-to-market upside of roughly 11% on
  rollover.
• Roof replaced in 2021; HVAC units serviced under contract through 2027.

TENANCY
The property is 94% leased to eleven tenants. The two largest tenants represent
38% of base rent. Management reports no outstanding tenant disputes.

PROJECTED PERFORMANCE
Year 1 pro forma NOI is projected at $918,000 assuming renewal of all expiring
leases at market and a 4% vacancy allowance. Seller has not deducted a
management fee or replacement reserves from the stated trailing figure.

PROCESS
Offers are requested in the form of a non-binding letter of intent. Seller will
consider a 30-day diligence period with a 10-day financing contingency. Seller
has indicated a preference for buyers able to close without a financing
contingency.`,

  "Rent Roll.xlsx": `RENT ROLL — AS OF LAST MONTH END

Unit  Tenant                     SF      Base rent/yr   Lease expiry   Notes
101   Meridian Dental            3,200   $92,800        14 months      Option to renew, one 5-yr
102   Cassava Kitchen            2,450   $71,050        3 months       Holdover risk, no option
103   Northbridge Physio         1,900   $53,200        26 months      —
104   Avery & Lowe Accounting    2,100   $61,950        41 months      —
105   VACANT                     1,750   —              —              Vacant 7 months
106   Pike Street Cycles         1,400   $37,800        19 months      Below market, ~14% under
107   Hallman Insurance          2,800   $78,400        9 months        Tenant has not responded to renewal
108   Studio Nine Salon          1,150   $34,500        31 months      —
109   Fortuna Bakery             1,600   $46,400        52 months      —
110   Brightpath Tutoring        1,300   $35,100        6 months       Requested early termination
111   Lakeside Legal             2,350   $68,150        37 months      —

Total leased SF: 20,250 of 22,000 (92.0% occupancy by area)
Total annual base rent: $579,350
Recoveries (CAM, tax, insurance): $214,600
Gross scheduled income: $793,950
Operating expenses (actual, trailing twelve): $241,800
NET OPERATING INCOME (actual): $552,150

ANALYST NOTE
Occupancy by area is 92.0%, not the 94% stated in the offering memorandum, and
actual NOI of $552,150 is materially below the $864,300 stated there. Three
leases representing $141,250 of base rent expire within nine months, two of
which show renewal risk in the notes above.`,

  "Lender Term Sheet.pdf": `INDICATIVE TERM SHEET — NOT A COMMITMENT

Loan amount: up to $7,800,000
Loan to value: 65% maximum, based on lender's own appraisal
Debt service coverage ratio: minimum 1.30x on in-place net operating income
Interest rate: SOFR plus 245 basis points, floating
Term: 5 years, interest-only for the first 24 months
Origination fee: 0.75% of loan amount
Recourse: partial, 25% principal guarantee burning off at stabilisation
Expiry of this indication: 21 days from issue

CONDITIONS PRECEDENT
• Satisfactory third-party appraisal, environmental and property condition
  reports.
• Minimum 90% physical occupancy at closing.
• Evidence of replacement reserves funded at $0.25 per square foot annually.
• Lender approval of any lease exceeding 5,000 square feet.

ANALYST NOTE
The 1.30x coverage test applied to actual in-place NOI of $552,150 supports
materially less debt than the headline $7,800,000, and the 90% occupancy
condition is tight against current occupancy of 92.0% with three near-term
expiries.`,

  "T-12.xlsx": `TRAILING TWELVE MONTH OPERATING STATEMENT

Gross scheduled rent                 $579,350
Recoveries                           $214,600
Vacancy and credit loss              ($38,200)
Effective gross income               $755,750

Property taxes                       ($96,400)
Insurance                            ($31,200)
Utilities                            ($28,900)
Repairs and maintenance              ($41,100)
Management fee (4% of EGI)           ($30,230)
Administrative                       ($14,000)
Total operating expenses            ($241,830)

NET OPERATING INCOME                 $513,920

ANALYST NOTE
This statement includes a management fee; the offering memorandum's stated NOI
does not. Normalising for the fee and for actual rather than projected vacancy
accounts for most of the gap between $864,300 and the figures here.`,
};

const FALLBACK = `No text extract is available for this document in the demo
dataset. The file is present on the deal but has not been parsed.`;

export function documentText(filename: string): string {
  return DOC_CONTENT[filename] ?? FALLBACK;
}

export function hasDocumentText(filename: string): boolean {
  return filename in DOC_CONTENT;
}
