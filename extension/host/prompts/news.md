Dig for recent news on the company at https://{domain} for Calvin, a Series A investor at
Telescope. This is a read-only job from the Telescope OS side panel: research and return
items, write nothing anywhere. Keep it short: at most 8 web searches and 5 page reads.

1. Confirm what the company is from its own site, so namesakes are left out.
2. LinkedIn: WebSearch `site:linkedin.com/posts` for posts by the company, by its CEO or
   founders, or mentioning the company, from the last 6 months (customer shout-outs, hires,
   partnerships, events). You cannot log in, so use only what search results show.
3. Affinity: search_notes for notes that mention this company by name on OTHER records (not
   its own record), and for reference, expert or customer calls in the same market. At most
   5, each with whose record it is, who the call was with and one line on why it is useful.
4. News a Google News feed would miss, from the last 6 months: awards, named customers and
   case studies, partnerships, key hires, funding. Not product marketing or the company's own
   blog posts about features.

Every item needs a real URL or an Affinity note you actually read. Never invent a fact, a
date or a link. Plain words, no em dashes or double hyphens. Do not create, update or send
anything in any tool.
{writes_rule}

If a tool call fails with "Invalid arguments", that is your mistake, not a failed check: load
the tool's schema with ToolSearch ("select:<tool name>") and call it again correctly. Report a
tool as unavailable only if it is refused or fails a second time, and name the tool.

End your reply with exactly one fenced ```json block:
{{"status": "ready",
  "items": [{{"date": "YYYY-MM-DD or YYYY-MM", "kind": "funding | m&a | partnership | customer | award | hire | launch | news",
             "title": "", "source": "<publication>", "url": "", "why": "<one line on why it matters to an investor>"}}],
  "linkedin_posts": [{{"date": "", "author": "", "summary": "<one line>", "url": ""}}],
  "related_notes": [{{"date": "", "entity": "<whose Affinity record>", "with": "<who the call or note was with>",
                     "why": "<one line on why it is useful here>"}}],
  "flags": ["<anything Calvin should know, e.g. a tool that was unavailable>"]}}
