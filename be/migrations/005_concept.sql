-- 2026-12-30: the site's "Concept film" chip and the one-line paragraph under a card on /ads used to be hardcoded lists in the
-- website (data.js CONCEPT_FILMS / AD_BLURBS, keyed by title), so a film uploaded in the admin could never have them.
-- Now they are the film's own: `concept` (the chip) and the existing `description` column (the line), both set in the admin.
alter table videos add column if not exists concept boolean not null default false;

-- the four films that carried the chip and a line in the website's lists keep them (matched by their admin title; a title that
-- is not there is simply not touched)
update videos set concept = true where title in ('Fragrance Film', 'Nivara Cream', 'Chatak Bites', 'Anyra Slushie');
update videos set description = 'An evening, a memory, and one question — will he remember?' where title = 'Fragrance Film' and coalesce(description, '') = '';
update videos set description = 'A fingertip sinks into the cream, close enough to feel.' where title = 'Nivara Cream' and coalesce(description, '') = '';
update videos set description = 'The crackle of the bag, and the reach for one more.' where title = 'Chatak Bites' and coalesce(description, '') = '';
update videos set description = 'Strawberry pink, foam, and a grin under the shower.' where title = 'Anyra Slushie' and coalesce(description, '') = '';
