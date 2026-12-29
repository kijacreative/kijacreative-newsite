/* ==========================================================================
   SERVICE LANDING PAGES — five capability lines, one eight-block skeleton.
   Blocks: 1 problem hero · 2 cost of inaction · 3 where it sits ·
           4 how we work it · 5 live demonstration · 6 matched proof ·
           7 objections · 8 dual CTA
   ========================================================================== */

export const services = [
  {
    slug: 'creative-strategy',
    name: 'Creative Strategy',
    sequence: 'first',
    sequenceNote: 'Nothing downstream is cheap until this is settled. Design without a position is decoration, and decoration gets argued about forever.',
    assumes: 'Nothing. This is where the work starts.',
    problem: 'You can describe what you do. You can’t describe why it matters.',
    lede: 'Positioning, messaging, naming and category framing — the decisions that make every later decision faster.',
    costs: [
      { t: 'You compete on price', d: 'When the buyer can’t tell the difference between you and the next quote, the only remaining variable is the number at the bottom.' },
      { t: 'Every project restarts the argument', d: 'Without a written position, each new campaign relitigates what the company is. That is expensive, and it is paid in your time.' },
      { t: 'Good work gets rejected for the wrong reason', d: 'Teams reject work that feels wrong when what they mean is the strategy was never agreed. The design takes the blame.' }
    ],
    process: [
      { t: 'Excavate', d: 'Interviews with your team, your best clients and — where it is useful — the ones who chose someone else.', out: 'Findings memo' },
      { t: 'Name the problem', d: 'The real one, in the market’s language rather than yours. This is usually the uncomfortable part.', out: 'Positioning statement' },
      { t: 'Frame the category', d: 'Where you sit, what you are compared against, and what you deliberately are not.', out: 'Category map + competitive frame' },
      { t: 'Write the language', d: 'The words your team uses on calls, on the site and in the deck. One vocabulary, everywhere.', out: 'Messaging framework' }
    ],
    demo: {
      t: 'The Brand Signal Test, right here',
      d: 'Twelve questions, scored across positioning, identity, digital presence and system clarity. It gives you a real diagnosis and the three areas to fix first — before you pay us anything. That is the demonstration: if the free version is this specific, the paid version is not a mystery.',
      cta: { label: 'Take the test', href: '/the-kija-method' },
      embed: 'signal-test'
    },
    proof: ['oak-cliff-pilates', 'latino-arts'],
    objections: [
      { q: 'We already know who we are', a: 'Possibly. The test is whether five people on your team describe it the same way without checking with each other. If they do, you don’t need this and we’ll say so on the call.' },
      { q: 'How long does this take?', a: 'Strategy work is measured in weeks, not months, and the deliverable is a document short enough that people actually read it. We’ll scope the specific timeline once we know how many stakeholders have a veto.' },
      { q: 'We tried a positioning exercise before and nothing changed', a: 'Usually because it ended at a document. Ours ends at applied language — the site, the deck, the sales call — because a position nobody uses is just a nicer way to describe the same problem.' }
    ],
    secondaryCta: { label: 'Test your brand signal', href: '/the-kija-method' }
  },

  {
    slug: 'brand-development',
    // Search metadata and the opening answer (src/pages/services.js). The hero h1 stays the editorial line.
    search: {
      title: 'Dallas Branding Agency for Small Businesses | Kija Creative',
      description: 'Branding for small and growing businesses in Dallas: a logo, colors, type, templates and guidelines your team can actually use. See the Oak Cliff Pilates system.'
    },
    eyebrow: 'Brand Development · Branding for small businesses in Dallas',
    answer: {
      lead: 'Kija Creative is a Dallas branding agency for small and growing businesses. We build identity systems, not just logos: the logo, colors, type, voice, templates and guidelines your team needs to make on-brand work without us in the room.',
      cards: [
        { t: 'Who it helps', d: 'Owners whose business has outgrown the logo they started with, or who are adding a location, a product line or a team and see things starting to look different everywhere.' },
        { t: 'What you get', d: 'A core identity (logo, colors, type), rules for using it, the templates you use most, such as social posts, signage and presentations, and guidelines written for the person who has to use them.' },
        { t: 'When it makes sense', d: 'After you know who you are for and what you want to be known for. If that is not written down yet, we start with [Creative Strategy](/services/creative-strategy).' }
      ],
      details: [
        { h: 'Logo refresh or identity system?', p: 'A logo refresh updates one mark. An identity system gives you the rules around it: which color does which job, how headlines are set, and what goes on a sign, a social post or a slide. If your current rules still work, a refresh is the smaller job and we will tell you so before we quote.' },
        { h: 'How the pieces connect', p: 'For [Oak Cliff Pilates](/work/oak-cliff-pilates), one master system covers three Dallas studios. Signage, social templates and each studio’s own line come from the same rules, so every location feels local and the brand still reads as one family. The same approach works for any business that has to stay consistent across locations, partners or a growing team.' },
        { h: 'What affects the price', p: 'How many pieces we design, how many locations or sub-brands need their own version, and whether positioning work is needed first. We quote after a short call, once we know which of those apply.' },
        { h: 'What happens next', p: '[Book a call](/book) and tell us what you have today and where it is breaking down. If you would like an outside read first, request a [free brand review](/brand-review).' }
      ],
      question: { href: '/insights/what-a-brand-system-includes', label: 'What is actually in a brand system?' },
      proof: 'oak-cliff-pilates'
    },
    name: 'Brand Development',
    sequence: 'second',
    sequenceNote: 'Runs after positioning and before the website. Building a site on an unfinished identity means building it twice.',
    assumes: 'A settled position. If that is not written down yet, start with Creative Strategy.',
    problem: 'You have a logo. You don’t have a brand.',
    lede: 'Identity systems, guidelines and applications — built so other people can use them without you in the room.',
    costs: [
      { t: 'Everything takes longer than it should', d: 'Each new asset becomes a fresh negotiation about what it should look like. Multiply that by everything you make in a year.' },
      { t: 'Recognition never compounds', d: 'Inconsistent output means every impression starts from zero. You pay for reach and get none of the accumulation.' },
      { t: 'You become the bottleneck', d: 'If you are the only person who knows whether something is on-brand, nothing ships while you are busy.' }
    ],
    process: [
      { t: 'Define the system', d: 'Not a logo — the rules. Colour roles, type scale, spacing, motion, photography direction, voice.', out: 'Design system specification' },
      { t: 'Build the core', d: 'Identity, marks, typography and palette, tested against the hardest real application rather than a mockup.', out: 'Core identity kit' },
      { t: 'Apply it hard', d: 'The awkward cases: signage, merch, a spreadsheet, a slide someone makes at 11pm.', out: 'Application library' },
      { t: 'Hand it over', d: 'Guidelines written for the person who has to use them, plus files organised the way they get searched for.', out: 'Brand guidelines + asset library' }
    ],
    demo: {
      t: 'Our own system, published',
      d: 'Every token, type step, motion rule and voice principle behind this site is public at /brand-system. Not a case study of a system — the actual system this page is rendered from. If we could not do it for ourselves, you should not let us do it for you.',
      cta: { label: 'Open our brand system', href: '/brand-system' }
    },
    proof: ['oak-cliff-pilates', 'blue-plate-network'],
    objections: [
      { q: 'We just need a refresh, not a rebuild', a: 'Often true. The difference is whether the current system has rules worth keeping. We will tell you which one you are looking at before we quote it, and a refresh is a smaller number.' },
      { q: 'Our industry is conservative', a: 'Restraint is a design decision, not an absence of one. Altacrest Capital is in the room precisely because the work is disciplined. Conservative does not mean generic.' },
      { q: 'Can’t we do this in-house?', a: 'If you have someone who can hold a system and enforce it, yes. Most teams have someone who can make assets, which is a different skill. That is worth being honest about before you spend the money.' }
    ],
    secondaryCta: { label: 'Request a brand review', href: '/brand-review' }
  },

  {
    slug: 'website-design',
    search: {
      title: 'Dallas Web Design for Small Businesses | Kija Creative',
      description: 'Website design and development for small businesses in Dallas: fast, mobile-friendly sites built to bring in bookings and inquiries. See what affects the cost.'
    },
    eyebrow: 'Website Design · Web design for small businesses in Dallas',
    answer: {
      lead: 'Kija Creative designs and builds websites for small and growing businesses in Dallas and across Texas. You get a fast, mobile-friendly site with clear copy, a structure built around how your customers decide, and tracking on every booking and inquiry.',
      cards: [
        { t: 'Who it helps', d: 'Businesses whose site looks fine but does not bring in work, and businesses launching something new that need the site to do some of the selling.' },
        { t: 'What you get', d: 'Strategy, copywriting, design, development, launch and analytics setup, handed over with the logins and documentation so you own it.' },
        { t: 'When it makes sense', d: 'Once your brand is settled, and before you spend serious money on ads. Traffic sent to a site that does not convert is money spent finding that out.' }
      ],
      details: [
        { h: 'What affects the cost', p: 'We quote website projects after a call. The biggest factors are page count and interactive features. Tell us which pages you need and what customers should be able to do, such as book a class or request a quote. If you are rebuilding brand and site together, see the [Launch Kit](/launch-kit).' },
        { h: 'What we handle, and what you supply', p: 'We handle the plan, the words, the design, the build and the tracking. You supply the decisions and the access: who the site is for, what you sell, photos or time for a shoot, logins for your domain and booking tools, and one person who can approve copy.' },
        { h: 'How you will know it works', p: 'We track the actions that matter separately: a click on a booking button, a completed booking, a form that was sent successfully and a tap on your phone number. That shows which pages and sources bring in real inquiries, not just visits.' },
        { h: 'A real booking path', p: 'For [Van Country](/work/van-country), the site leads with the trip rather than the fleet, so a group can work out which van suits them and book directly. On this site, every Book a call button goes to [one short page](/book) and each step is tracked.' }
      ],
      question: { href: '/insights/website-conversion-rate-benchmarks', label: 'What is a good conversion rate for a services website?' },
      proof: 'van-country'
    },
    name: 'Website Design',
    sequence: 'third',
    sequenceNote: 'Runs after the brand system exists and before you spend a dollar on paid. Sending traffic to a site that does not convert is a way of paying to learn that.',
    assumes: 'A brand system, or at minimum an agreed position. We can build one alongside if not.',
    problem: 'Your site is a brochure. It should be a filter.',
    lede: 'Conversion-focused design and build. The site’s job is to qualify, not to document.',
    costs: [
      { t: 'You pay for traffic that leaks', d: 'Every dollar of paid or content spend lands on a page that converts at whatever rate it happens to convert at. That rate is the multiplier on everything else you do.' },
      { t: 'Your sales calls start from zero', d: 'A site that filters means the call opens with a qualified prospect. A site that documents means the call opens with an explanation.' },
      { t: 'Speed becomes a tax', d: 'Slow pages lose mobile visitors before they see anything. That loss is invisible in your analytics because they never arrive.' }
    ],
    process: [
      { t: 'Map the decision', d: 'What a visitor needs to believe, in what order, before they act. The sitemap comes out of that, not the other way round.', out: 'Decision map + sitemap' },
      { t: 'Write before designing', d: 'Copy first, always. Design that waits on words gets filled with placeholder thinking.', out: 'Copy deck' },
      { t: 'Design the system, not the pages', d: 'Components and states — including the empty, error and loading ones everyone forgets.', out: 'Page designs + component library' },
      { t: 'Build and instrument', d: 'Fast, accessible, measured. Every CTA carries a stable event name from day one.', out: 'Live site + analytics plan' }
    ],
    demo: {
      t: 'Our own numbers, in the footer',
      d: 'Scroll to the bottom of any page on this site. The Core Web Vitals and page weight are published there and updated at every deploy. Anyone can verify them in thirty seconds. Most agencies selling website performance will not show you theirs.',
      cta: { label: 'See the numbers', href: '#footer' }
    },
    proof: ['van-country', 'event-weis'],
    objections: [
      { q: 'We just rebuilt two years ago', a: 'Then the question is not the design, it is the conversion rate. If you know it and it is fine, you do not need us. If you do not know it, that is the actual finding.' },
      { q: 'What does a site cost?', a: 'We quote website projects after a call. The biggest factors are page count and interactive features. Tell us which pages you need and what customers should be able to do, such as book a class or request a quote, and we will scope it from there.' },
      { q: 'Our last agency took nine months', a: 'Usually because content was not ready when design started. We write the copy deck before design begins, which removes the thing that causes almost every overrun.' }
    ],
    secondaryCta: { label: 'Request a brand review', href: '/brand-review' }
  },

  {
    slug: 'marketing-automation',
    search: {
      title: 'Custom Marketing CRM & Automation | Kija Creative',
      description: 'Custom marketing CRM builds and automation for small and growing businesses: lead capture, pipeline, follow-up and integrations, from a Dallas creative agency.'
    },
    eyebrow: 'Marketing Automation · Custom marketing CRM builds',
    answer: {
      lead: 'Kija Creative builds custom marketing CRMs for small and growing businesses. A CRM keeps every lead, conversation and next step in one place. We set it up around how you sell, then add the automatic follow-up that keeps leads from going quiet.',
      cards: [
        { t: 'Who it helps', d: 'Businesses tracking leads in an inbox or a spreadsheet, and businesses with a CRM that nobody uses because it does not match how they work.' },
        { t: 'What you get', d: 'A CRM built for your sales process, with the forms, pipeline stages, tags, follow-up messages and integrations your business needs.' },
        { t: 'When it makes sense', d: 'When leads are coming in and some are slipping away. It works well alongside a new [website](/services/website-design), because the two should be designed together.' }
      ],
      details: [
        { h: 'Built case by case', p: 'We start with how a lead reaches you today and what should happen next. The build follows that, so you are not paying for features you will not use.' },
        { h: 'What affects the price', p: 'How many ways leads come in, how many follow-up paths you need, which tools it connects to and whether there are contacts to move over. We quote after a call. [Book a call](/book) and walk us through it.' }
      ],
      question: { href: '/insights/speed-to-lead', label: 'How fast do you need to respond to a new lead?' },
      proof: null
    },
    name: 'Marketing Automation',
    sequence: 'parallel',
    sequenceNote: 'Runs alongside the website build rather than after it. The follow-up system and the pages that feed it should be designed together.',
    assumes: 'Somewhere for leads to land. If that is an inbox, we start by fixing that.',
    problem: 'Leads come in. Then what? Usually nothing.',
    lede: 'CRM, lead flows, nurture and integrations — the part of marketing that runs while nobody is watching.',
    costs: [
      { t: 'Speed to lead decides the deal', d: 'The response that arrives in sixty seconds and the one that arrives tomorrow are competing for a decision that has usually already been made.' },
      { t: 'Attribution stays guesswork', d: 'Without a clean path from source to contact record, you cannot tell which channel deserves more budget. So the budget goes where it went last year.' },
      { t: 'Your pipeline lies to you', d: 'Stages that do not reflect how deals actually move produce forecasts nobody trusts and reports nobody reads.' }
    ],
    process: [
      { t: 'Map what happens now', d: 'Every path a lead can take today, including the informal ones people invented to get around the system.', out: 'Current-state flow map' },
      { t: 'Design the flows', d: 'What fires, when, to whom, and what a human still needs to do. Automation that hides a person is worse than none.', out: 'Workflow specification' },
      { t: 'Build and connect', d: 'Forms, fields, tags, pipeline stages, sequences and the integrations between them.', out: 'Configured CRM + live workflows' },
      { t: 'Test every path end to end', d: 'Contact created, correct tags, correct stage, correct sequence, correct attribution. Every path, before launch.', out: 'QA log + documentation' }
    ],
    demo: {
      t: 'You are already in it',
      d: 'Every form on this site triggers an instant, specific, personalised response — not a generic auto-reply, and not a "we’ll be in touch". Fill one in and watch what happens. That experience is the pitch; there is nothing else to show you.',
      cta: { label: 'Try the Fit Finder', href: '/fit-finder' }
    },
    proof: ['honeycomb', 'event-weis'],
    objections: [
      { q: 'We already have a CRM', a: 'Most people do. The question is whether the stages match how your deals actually move and whether anything happens automatically. Half-used CRMs are the norm, not the exception.' },
      { q: 'Automated messages feel impersonal', a: 'Bad ones do. The fix is specificity — referencing what someone actually told you — not sending less. A generic email written by a human is still generic.' },
      { q: 'This sounds like a big project', a: 'It can be phased. Speed-to-lead on one path is usually a week of work and the single highest-return change available to most businesses.' },
      { q: 'Can AI handle the follow-up?', a: 'It can do part of it, such as sorting inquiries and drafting a reply for your team to review. We scope that as a custom [creative AI system](/services/creative-ai-systems), usually after the basic follow-up path works.' }
    ],
    secondaryCta: { label: 'Find your fit', href: '/fit-finder' }
  },

  {
    slug: 'ongoing-marketing',
    search: {
      title: 'Dallas Digital Marketing Agency | Kija Creative',
      description: 'Monthly digital marketing for small and growing businesses in Dallas: ads, content and email with clear goals and a monthly review of what worked and what to stop.'
    },
    eyebrow: 'Ongoing Marketing · Digital marketing for small businesses in Dallas',
    answer: {
      lead: 'Kija Creative runs digital marketing for small and growing businesses in Dallas. Each month we plan, run and review your campaigns across search, social, content and email, then move effort and budget toward what brings in customers.',
      cards: [
        { t: 'Who it helps', d: 'Businesses with a settled brand and a website that converts, who want steady, measurable growth instead of one-off campaigns.' },
        { t: 'What you get', d: 'A monthly plan, campaign setup and management, content for the channels you use, email, and a one-page review of what worked and what we are changing.' },
        { t: 'When it makes sense', d: 'After the brand and site are ready. If the site is leaking visitors, more traffic makes the leak bigger, so we will say to fix that first.' }
      ],
      details: [
        { h: 'What happens each month', p: 'We set or update the plan, run paid search and social, produce the content and emails that feed them, and check that tracking is still accurate. At the end of the month you get a short review and a recommendation for the next one.' },
        { h: 'What we measure', p: 'Leads and bookings by source, what each lead costs, and which pages turn visitors into inquiries. We agree what counts as a lead with you before we start, so the numbers mean the same thing every month.' },
        { h: 'How budget decisions are made', p: 'We start from your current baseline. Each month, budget moves toward the channels bringing in qualified leads, and anything that is not working gets stopped rather than defended. Your ad budget and our fee are agreed on the call and written into your proposal.' },
        { h: 'What happens next', p: '[Book a call](/book) and bring whatever numbers you have today. If you want to see how we work first, [see what we are running now](/now) or the [Mammogram Poster Girls](/work/mammogram-poster-girls) project.' }
      ],
      question: { href: '/insights/when-to-start-paid-ads', label: 'When should you start running paid ads?' },
      proof: 'mammogram-poster-girls'
    },
    name: 'Ongoing Marketing',
    sequence: 'fourth',
    sequenceNote: 'Runs last, and runs forever. Campaigns pointed at a weak position and a leaking site amplify the problem rather than the business.',
    assumes: 'A position, a system and a site that converts. If any of those are missing, spend there first.',
    problem: 'Campaigns without a system are just expensive guessing.',
    lede: 'Content, ads, campaigns and reporting — run monthly against a system, not invented monthly from scratch.',
    costs: [
      { t: 'Spend without a baseline', d: 'If you do not know what a lead is worth and where it came from, more budget just produces more noise faster.' },
      { t: 'Nothing compounds', d: 'Campaigns built from scratch each month never build an audience. The tenth month looks exactly like the first.' },
      { t: 'Reporting nobody acts on', d: 'A dashboard is not a decision. If a report does not change what happens next month, it is theatre.' }
    ],
    process: [
      { t: 'Set the baseline', d: 'What a lead costs, what it is worth, what converts today. No optimisation before this exists.', out: 'Baseline report' },
      { t: 'Build the calendar', d: 'Pillars mapped to capability lines, formats chosen for what you can sustain rather than what looks impressive.', out: 'Content + campaign calendar' },
      { t: 'Run and instrument', d: 'Paid, organic and email against shared tracking, so channels can be compared honestly.', out: 'Live campaigns + tracking' },
      { t: 'Review and reallocate', d: 'Monthly. What worked gets more, what did not gets killed rather than defended.', out: 'Monthly review + reallocation' }
    ],
    demo: {
      t: 'The live campaign shelf',
      d: 'At /now we publish what we are actually running this month — for clients and for our own business. Including the things that are not working yet. It is the least comfortable page on this site, which is exactly why it is on it.',
      cta: { label: 'See what we’re running', href: '/now' }
    },
    proof: ['van-country', 'mammogram-poster-girls'],
    objections: [
      { q: 'We’ve been burned by retainers', a: 'Usually by ones that bill for activity rather than outcomes. Ask any agency what they would kill if it stopped working. The answer tells you which kind you are talking to.' },
      { q: 'Can we start small?', a: 'Yes. We can start with a small, time-boxed test campaign, agree up front what it is meant to show, and decide together whether to keep going. We set the budget on the call.' },
      { q: 'How long before this works?', a: 'Paid gives signal in weeks. Content and organic compound over quarters. Anyone promising you a specific date is guessing, and we would rather say so.' }
    ],
    secondaryCta: { label: 'See what we’re running now', href: '/now' }
  }
];


/* ==========================================================================
   CREATIVE AI SYSTEMS. Kept out of `services` on purpose: the homepage sequence, the fanned cards, the /work filters and
   the "five capability lines" copy all read that array, and this work runs beside the sequence, not inside it. It uses
   the same page skeleton (src/pages/services.js) and gets its own section on /services.
   Copy rule: every system is bespoke. Show examples, never a fixed menu, and no client projects here (owner's call).
   ========================================================================== */
export const aiSystems = {
  slug: 'creative-ai-systems',
  name: 'Creative AI Systems',
  search: {
    title: 'Custom Creative AI Systems for Small Business | Kija Creative',
    description: 'Kija Creative is a Dallas creative agency that builds custom creative AI systems for small businesses. Each one is scoped around your brand, your tools and your needs.'
  },
  eyebrow: 'Creative AI Systems · Custom built by a Dallas creative agency',
  sequence: 'alongside the rest',
  sequenceNote: 'It can start whenever one job is worth fixing. It works best once your brand rules are written down, because those rules are what the system follows.',
  assumes: 'A clear offer, some examples of work you are happy with, and one person who can say what good looks like.',
  problem: 'Creative AI systems, built around your business.',
  lede: 'No fixed menu. We look at how you work, find where AI would help, and build for that.',
  answer: {
    lead: 'A creative AI system is a set of AI tools and brand rules, set up to do a specific job in your business. Kija Creative is a Dallas creative agency that builds custom ones for small and growing businesses. Every project is scoped case by case, because no two businesses need the same thing.',
    cards: [
      { t: 'Who it helps', d: 'Owners and small teams who repeat the same creative, marketing or sales work, and teams already using AI tools who get a different result from every person.' },
      { t: 'What you get', d: 'A system designed for your situation. We agree on what it does, what it connects to and how your team will use it before we build anything.' },
      { t: 'When it makes sense', d: 'When there is a job worth fixing and you can show what good looks like. If your brand is not settled yet, start with [Brand Development](/services/brand-development).' }
    ],
    detailsIntro: 'Every system is different. These are examples of what one can do, not a list to choose from.',
    details: [
      { h: 'Example: content', p: 'Turn one idea, project or conversation into drafts for your site, email and social channels, written to your brand voice.' },
      { h: 'Example: leads and follow-up', p: 'Sort new inquiries, draft a specific reply and remind your team what to do next. This connects to the CRM work in [Marketing Automation](/services/marketing-automation).' },
      { h: 'Example: sales tools', p: 'Give each prospect something made for them, such as a report, an estimate or a proposal draft.' },
      { h: 'What affects the price', p: 'What the system has to do, which tools it connects to and how much brand material already exists. Some AI tools also charge for use, so we talk those costs through with you. [Book a call](/book) and tell us what you need.' }
    ],
    question: null,
    proof: null
  },
  costs: [
    { t: 'Everyone prompts differently', d: 'Five people using the same tool produce five versions of your brand. The time you saved goes back into fixing the drafts.' },
    { t: 'It sounds like everyone else', d: 'A general AI tool knows nothing about your customers, your offer or the words you avoid. Without that, it gives you the average of the internet.' },
    { t: 'You bend to fit the tool', d: 'Off-the-shelf tools are built for everyone. Your team ends up changing how it works to suit the software, instead of the other way around.' }
  ],
  process: [
    { t: 'Learn how you work', d: 'We look at what your team does, where the time goes and what you have already tried.', out: 'Opportunity list' },
    { t: 'Scope it for you', d: 'We agree on the job, the brand rules, the tools involved and what a person should check.', out: 'Written scope + quote' },
    { t: 'Build and test', d: 'We build it, run it on real examples and compare the results with work you are happy with.', out: 'Working system' },
    { t: 'Put it to work', d: 'We get it running with your team, in the way we agreed in the scope.', out: 'Live system' }
  ],
  demo: {
    t: 'The rules come first, and ours are public',
    d: 'An AI tool can only stay on brand if the brand is written down. Our own type, color, motion and voice rules are published in full, so you can see the kind of source material a system like this needs before you pay for one.',
    cta: { label: 'Open our brand system', href: '/brand-system' }
  },
  proof: [],
  faqTitle: 'Questions about creative AI systems',
  faqSchema: true,
  objections: [
    { q: 'What is a creative AI system?', a: 'A set of AI tools and brand rules, set up to do a specific creative, marketing or sales job in your business. It could draft content in your voice, help you answer new leads or prepare material for a prospect.' },
    { q: 'Do you have set AI packages?', a: 'No. We scope AI systems case by case. We start with how your business works and what you need, then propose something that fits.' },
    { q: 'How is this different from using ChatGPT ourselves?', a: 'A general tool does not know your business until someone explains it. A custom system is set up with your voice, your facts and your examples, and it can connect to the tools you already use. If a shared set of prompts is all you need, we will tell you.' },
    { q: 'Will the work still sound like us?', a: 'That is the reason to build it around brand rules. We write down your voice and test the system against work you are already happy with.' },
    { q: 'Does this replace our team or a designer?', a: 'No. It takes on repeated work so people can spend their time on ideas, judgment and customers. Good taste will not be replaced.' },
    { q: 'How much does a creative AI system cost?', a: 'We quote each one after a call. The price depends on what it has to do, which tools it connects to and how much brand material you already have.' }
  ],
  secondaryCta: { label: 'Request a brand review', href: '/brand-review' }
};

/* Every service page the site builds: the five-step sequence plus the work that runs beside it. */
export const allServices = [...services, aiSystems];

export const serviceBySlug = (s) => allServices.find((x) => x.slug === s);
export const serviceName = (s) => (serviceBySlug(s) || { name: s }).name;
