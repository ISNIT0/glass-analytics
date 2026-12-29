---

"dataflare-cli": patch
"dataflare-web": patch
---

Changing the date range in the dashboard keeps the page's other settings. On a segment page (a page, source, country or device opened from a report), it used to drop which segment was open, and the report failed with "Property name cannot be empty". It also dropped active filters, the chart metric and the tab. Removing one filter chip no longer drops all but one of the others.
