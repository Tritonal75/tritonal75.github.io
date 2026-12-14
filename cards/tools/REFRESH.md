# Refreshing the card data

This is the procedure for the monthly refresh. Its purpose is to keep the files
in `cards/data/cards/` matching what each issuer's official page says today, so
that the owner never edits card data by hand. The owner's only job is to read
the pull request this procedure produces.

Work on a new branch made from the latest `master`. Change only files under
`cards/data/`. Never merge the pull request yourself.

## 1. Fetch the official pages

```
node cards/tools/fetch-sources.mjs <a temporary folder outside the repository>
```

For each source URL in each card file this saves the page as served
(`N.html`), its visible text (`N.page.txt`), the text held in its scripts
(`N.embedded.txt`) and, when Playwright is installed, the text after scripts
have run (`N.rendered.txt`). PDFs are saved as they are.

A line starting with `FAIL` means the page did not load or has moved. Find the
card's current page on the same issuer's site and put the new URL in the card
file. If the host is blocked by the network settings, do not work around it:
leave the card unchanged and say so in the pull request.

Use only the issuer's own pages as sources: `americanexpress.com`,
`creditcards.chase.com`, `td.com`, `cards.barclaycardus.com`. Blogs and comparison sites are allowed for
one thing only, an Amex welcome offer (see below), and must be marked
`"source": "third_party"`.

## 2. Compare each card file with its pages

Go through every field of the card file and check it against the saved text:
annual fee, foreign transaction fee, base rate, each earn rate and its cap,
each credit (amount, period, enrolment, conditions, start and end dates),
perks, protections and the welcome offer. Also look for anything on the page
that the file does not have yet, such as a new credit.

Read `cards/data/card.schema.json` for the meaning of each field and the values
allowed.

Rules that have caught mistakes before:

- **Stay inside the card's own section.** Amex pages carry data for other cards
  in the same page (comparison tables, "you may also like"). A figure counts
  only if it sits in text that is clearly about this card. The embedded text is
  the worst for this: confirm anything found there against the page or rendered
  text.
- **Record only the card's own earn rate.** Chase pages advertise totals such
  as "9x total miles" or "up to 17X", which add the loyalty programme's own
  earnings. The card's rate is the part attributed to the card (3x and 6X in
  those examples).
- **Read the offer details, not only the headline.** Caps, "U.S. only",
  enrolment, spending conditions and end dates are in the fine print.
- **Never guess.** If the page does not state something, keep the old value and
  add a line to the card's `openQuestions`. If a period is stated only as "per
  year", use `year_unspecified`.
- **Amex welcome offers are personalised** and usually absent from the page.
  Leave the existing one alone unless the page states an offer.
- **Fixed-date credits roll forward.** When a page announces the next window of
  a credit (for example a new half-year), add it as a new credit and remove
  windows that ended before today.
- **Categories are fixed.** Use only ids from `cards/data/categories.json`. If
  a card gains a rate in a category the app does not have, do not invent one:
  describe it in `openQuestions` and in the pull request.

Try to settle the entries already in `openQuestions` and remove the ones the
pages now answer.

## 3. Update the dates

For every source page that was fetched and fully compared, set its
`verifiedAt` to today's date, whether or not anything changed. Leave the old
date on a source that could not be read.

## 4. Check

```
cd cards && npm test
```

This must pass. Do not change tests, the schema, or the validator to make it
pass. If a real change on an issuer's page cannot be expressed in the schema,
leave that card file as it was and explain the change in the pull request.

## 5. Open the pull request

Commit, push the branch and open a pull request against `master` titled
`Card data refresh: <month> <year>`. Open one even when nothing but the dates
changed, so the owner can see the check ran.

Write the description for someone who will only read it on a phone:

1. **What changed**, card by card, in plain words with old and new values
   ("Blue Cash Preferred: annual fee $95 to $105"). Say "No changes" for a card
   with none.
2. **What this means for you**: credits that are new, ending, or changing
   amount, and any change that alters which card wins a category.
3. **Could not check**: pages that failed, and facts the pages do not state.
4. **Needs a decision**: anything that did not fit the schema.

Then stop. The owner reviews and merges.
