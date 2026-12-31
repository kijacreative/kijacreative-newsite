/* ==========================================================================
   INSIGHTS — answer-first articles (/insights/<slug>)
   Format: the first paragraph answers the question outright (that is what an
   answer engine quotes); the sections earn it. Proof cites only figures the
   live case studies publish. No borrowed statistics.
   ========================================================================== */

export const articles = [
  {
    slug: 'best-creative-services-in-dallas',
    q: 'How do you find the best creative services in Dallas?',
    a: 'Start with the problem, not the agency. Name what needs fixing, shortlist three teams whose work solves that kind of problem, and ask each the same questions about people, price and ownership.',
    answer: 'The best creative services in Dallas are the ones that fit the problem you have. Name what needs fixing, shortlist three teams who do that kind of work, and ask each the same questions about who does it, what it costs and what you own at the end.',
    tag: 'Hiring an agency', service: 'brand-development', read: '4 min',
    sections: [
      { h: 'What creative services include', p: [
        'Creative services is a broad label. It usually covers brand strategy and naming, logo and graphic design, websites, photography and video, social content, advertising and email. Some agencies now build AI systems for marketing work too.',
        'Few teams are equally strong at all of it. Kija Creative, which publishes this page, is a Dallas creative and design agency. We do [branding](/services/brand-development), graphic design, [websites](/services/website-design), [ongoing marketing](/services/ongoing-marketing) and [creative AI systems](/services/creative-ai-systems) for small and growing businesses. We would like your call, so read this as advice from one of the options.'
      ] },
      { h: 'Match the service to the problem', p: [
        'If people do not understand what you sell, start with strategy and messaging. If they understand it but you look smaller or older than you are, start with brand and graphic design. If they like you but do not call or buy, look at the website. If too few people know you exist, look at marketing and search.',
        'Write the problem down in one sentence before you contact anyone. It keeps each conversation on what you need, and it makes the proposals easier to compare.'
      ] },
      { h: 'Freelancer, studio or large agency', p: [
        'A freelancer suits one clear job, such as a logo or a flyer. A small studio suits work where several pieces have to match, such as a brand, a website and the marketing that follows. A large agency suits big media budgets and campaigns that run in many places at once.',
        'Being local helps when the work needs photo shoots, signs, print checks or time in your space. For a website or email campaign, it matters less than how clearly the team communicates.'
      ] },
      { h: 'Questions to ask before you hire', p: [
        'Who will do the work, and will I talk to them? Can you show me a project with a problem like mine? What is included, and what costs extra? How many rounds of changes do I get? Will I own the files, the website and the logins? What do you need from me, and when?',
        'Ask every team the same questions. A good answer is specific. If a team promises a number one ranking on Google or a mention in every AI answer, be careful, because no agency controls either one.'
      ] },
      { h: 'What it costs', p: [
        'Price depends on how many pieces you need, how much strategy comes first and whether the work is one project or ongoing. Ask for a written scope so you are comparing the same work, not only the same total.',
        'For reference, our set monthly packages are $500, $1,000 and $1,500. Each includes a website you can update yourself and regular search work, and ad spend is separate. Everything else is quoted after a call. The details are on our [pricing page](/pricing).'
      ] }
    ],
    inShort: [
      'Write the problem in one sentence before you look for an agency.',
      'Shortlist three teams and ask them all the same questions.',
      'Get the scope, the price and who owns the files in writing.'
    ],
    extraLink: { href: '/pricing', label: 'See our monthly packages' }
  },
  {
    slug: 'brand-before-website',
    q: 'Should you rebrand before rebuilding your website?',
    a: 'Yes, in almost every case. A website is an application of a brand system; building one before the system exists means building it twice.',
    answer: 'Yes, in almost every case. A website is an application of your brand: its structure comes from your positioning, its look from your identity system, and its words from your messaging. Build the site first and you will rebuild it once the brand catches up.',
    tag: 'Creative Strategy', service: 'creative-strategy', read: '6 min', related: 'van-country',
    sections: [
      { h: 'Why the order matters', p: [
        'A website quietly encodes dozens of brand decisions. Who it is for. What to say first. What to leave out. Which colour means "click here" and which means "pay attention". When those answers already exist, the site applies them. When they do not, the team makes them up in design reviews, one argument at a time, and the finished site freezes a set of guesses into code.',
        'When the brand work happens afterwards, and it usually does, most of those guesses are wrong in small ways that add up. The navigation reflects the old offer. The homepage leads with the thing you have stopped selling. Rebuilding then costs more than doing it in order would have.'
      ] },
      { h: 'What "rebrand" has to mean here', p: [
        'Not necessarily a new logo. Before a site, you need three things written down: a position (who you are the obvious choice for, and why), a messaging framework (the words your team uses on calls, on the site and in the deck), and an identity with rules rather than just files (colour roles, a type scale, image direction).',
        'Sometimes the existing identity survives intact and only the strategy changes. That is still a rebrand in the sense that matters, because the site is built on decisions instead of preferences.'
      ] },
      { h: 'When your current brand is strong enough to skip ahead', p: [
        'Not every business needs brand work before a new site. You can usually go straight to the rebuild when four things are true. You can say in one sentence who you are for and why they pick you, and your team says it the same way. Your logo, colors and type already have rules, even informal ones, and new work comes out looking related. The words on your current site still describe what you sell today. And customers who find you already understand what you do without a phone call to explain it.',
        'If all four hold, the brand is doing its job and the site is the thing holding you back. Spend the money on the [website](/services/website-design) and keep the brand as it is. If one or two are shaky, a short strategy and messaging pass before design starts is usually enough. If none of them hold, do the [brand work](/services/brand-development) first.'
      ] },
      { h: 'The exceptions', p: [
        'If your site is technically failing (insecure, unmaintainable, or broken on phones) and the brand underneath it is sound, rebuild on the system you have. And if a launch date is fixed weeks away, build a deliberately minimal site on interim rules and schedule the real one, knowingly, rather than pretending the interim site is the finished thing.'
      ] },
      { h: 'How we sequence it', p: [
        'Creative strategy first, brand development second, website third, with marketing automation built alongside and ongoing marketing on top. With Van Country we built the identity around "Ready to Roll?" before designing the site to convert browsing into booking. Direct bookings rose 83% and Google Ads conversion rose 2.1×, results the site could not have delivered on its own.'
      ] }
    ],
    inShort: [
      'A website applies a brand; it cannot stand in for one.',
      'Before the site: a written position, a messaging framework, and identity rules.',
      'Only skip the order for a technically failing site or a fixed date, and plan the rebuild.'
    ]
  },
  {
    slug: 'what-a-brand-system-includes',
    q: 'What is actually in a brand system?',
    a: 'Rules, not files. Colour roles, a type scale, spacing, motion, photography direction and voice. Enough that someone who has never met you can produce on-brand work.',
    answer: 'Rules, not files. Colour roles, a type scale, spacing, motion, photography direction and voice, written down well enough that someone who has never met you can produce on-brand work without asking.',
    tag: 'Brand Development', service: 'brand-development', read: '8 min', related: 'oak-cliff-pilates',
    sections: [
      { h: 'Files versus rules', p: [
        'A logo folder tells you which assets exist. It does not tell you which version goes on a dark photo, how big the headline should be on a flyer, or whether the new hire is allowed to use the accent colour for a button. Every one of those questions gets answered somewhere, and without a system it gets answered differently each time.',
        'A brand system answers them before they are asked. That is the whole job.'
      ] },
      { h: 'The parts', p: [
        'Positioning and messaging, so the words come from the same place as the visuals. A logo system with clear usage. Colour with roles, not just swatches: on our own site, mint means "you can click this" and is used for nothing else. A type scale with jobs for each size. Layout and spacing rules. Photography or illustration direction. Voice, with examples. And templates for the outputs you actually make most often.',
        'The templates matter more than most guides admit. A rule nobody can apply quickly gets ignored under deadline.'
      ] },
      { h: 'How you know it works', p: [
        'Give the guide and a template to someone who has never worked with you and ask for a flyer. If what comes back looks related to everything else, the system works. If it needs three rounds of "not quite", it is a style guide, not a system.',
        'Oak Cliff Pilates is the clearest test we have run. One master system flexes across three Dallas studios: Bishop Arts, Uptown and Lower Greenville. Each has its own neighbourhood line ("Strong before the inbox." for Uptown, "Slow morning, strong week." for Lower Greenville) while a shared master line holds the family together.'
      ] },
      { h: 'Where it lives', p: [
        'Somewhere it can be updated. A PDF goes stale the week after it is exported. We publish our own system as a live page that the site itself is rendered from, so the rules and the reality cannot drift apart.'
      ] }
    ],
    inShort: [
      'A brand system is the decisions, written down, not the asset folder.',
      'Colour needs roles, type needs jobs, and templates make the rules usable.',
      'Test it by handing it to a stranger and seeing whether the work comes back related.'
    ],
    extraLink: { href: '/brand-system', label: 'See our own system, published' }
  },
  {
    slug: 'website-conversion-rate-benchmarks',
    q: 'What is a good conversion rate for a B2B services website?',
    a: 'There is no single good number. Rates swing with where visitors come from and what you count as a conversion. The useful number is your own rate, by source, and whether it is rising.',
    answer: 'There is no single good number, because conversion rates swing with where visitors come from and what you count as a conversion. The useful number is your own current rate, measured by source and by conversion type, and whether it improves after a change.',
    tag: 'Website Design', service: 'website-design', read: '5 min', related: 'van-country',
    sections: [
      { h: 'Why benchmarks mislead', p: [
        'A conversion rate is a ratio of two things that vary wildly between businesses: who arrives, and what you count as converting. A site that gets most of its traffic from people searching its own name will convert far higher than one buying cold traffic from social. A form fill is not the same event as a booked call. Comparing your number to an industry average without accounting for either tells you very little.',
        'Compare yourself against yourself instead: the same definition, the same sources, over time.'
      ] },
      { h: 'A worked example (hypothetical numbers)', p: [
        'These figures are made up to show the arithmetic. They are not from a client or a study.',
        'Say a studio’s site gets 2,000 visits in a month. 1,200 come from people searching the studio’s name, and 36 of them book a class: 3%. 800 come from Instagram, and 8 book: 1%. Taken together the site converts at 2.2%, which sounds fine and hides the real story.',
        'Now say a redesign makes the class schedule easier to find, and Instagram visitors start booking at 2%. Branded search stays at 3%. The blended rate moves to 2.6%. Without the split by source you would not know which change worked, or that the Instagram traffic was where the opportunity was.'
      ] },
      { h: 'Measure it before you change anything', p: [
        'Decide what counts (form submission, booked call, phone call) and track each separately. Split the numbers by traffic source and by landing page. Give it a few weeks to settle into a baseline. Most redesigns skip this step, which is why most redesigns cannot say whether they worked.'
      ] },
      { h: 'What usually moves it', p: [
        'Clarity in the first screen: who this is for and what happens next. Fewer paths, each with stronger intent. Proof placed next to the ask rather than on a separate page. Forms that ask only what is needed. Fast pages. In short, a site that filters instead of documents.',
        'Van Country is a good example. The old site led with the fleet; the rebuild led with the trip, so visitors could work out which van suited them without leaving for a marketplace. Direct bookings rose 83%.'
      ] },
      { h: 'Traffic that is not ready yet', p: [
        'Not every visitor will enquire today, and pushing them harder rarely helps. Give them something useful to do instead, like a diagnostic or a case study that matches their situation, and a way back. That is a separate conversion worth measuring too.'
      ] }
    ],
    inShort: [
      'There is no universal benchmark; your own baseline, by source, matters most.',
      'Track each conversion type and each traffic source separately.',
      'Clarity, proof near the ask, and short forms usually move the number most.'
    ]
  },
  {
    slug: 'speed-to-lead',
    q: 'How fast do you need to respond to a new lead?',
    a: 'Inside five minutes to be competitive, inside sixty seconds to be memorable. After an hour you are usually competing for a decision that has already been made.',
    answer: 'Inside five minutes to be competitive, inside sixty seconds to be memorable. After an hour you are usually competing for a decision that has already been made.',
    tag: 'Marketing Automation', service: 'marketing-automation', read: '4 min', related: 'honeycomb',
    sections: [
      { h: 'Why speed beats polish', p: [
        'The moment someone fills in your form is the moment their interest is highest. They are often contacting more than one firm, and the first credible reply sets the frame for everything after it. A perfect response tomorrow loses to a good one now.'
      ] },
      { h: 'What a response actually is', p: [
        'Not a robotic "thanks, we will be in touch". A useful first reply confirms what they asked for, says what happens next and when, gives them a direct next step such as a calendar link, and, where it fits, shows one piece of relevant proof. It should read like it came from someone who looked at what they wrote.',
        'Fill in any form on this site and you will see the version we run for ourselves.'
      ] },
      { h: 'Build it as a system, not a habit', p: [
        'Speed that depends on somebody watching an inbox does not survive a busy week. Route every enquiry straight into the CRM with its source attached, give it an owner the moment it arrives, send a specific first reply automatically within a minute, and set a time by which a person follows up. Decide what happens out of hours.',
        'For Honeycomb we stood up marketing automation that nurtures from demo request through close. Demo bookings rose 67% and the sales cycle shortened by 18%.'
      ] },
      { h: 'What to measure', p: [
        'Time to first response, by source. The number of enquiries that never got a reply at all, which is usually higher than anyone expects. And what happens to the leads that came in at 6pm on a Friday.'
      ] }
    ],
    inShort: [
      'Answer within minutes; after an hour the decision is often made.',
      'The first reply should be specific and give a clear next step.',
      'Make it a system: CRM routing, an owner, an automatic first reply, a follow-up deadline.'
    ],
    extraLink: { href: '/fit-finder', label: 'Try a form and watch what happens' }
  },
  {
    slug: 'when-to-start-paid-ads',
    q: 'When should you start running paid ads?',
    a: 'After the position is settled and the landing page converts. Paid amplifies whatever is underneath it, including the problems.',
    answer: 'After your position is settled and your landing page converts. Paid amplifies whatever is underneath it, including the problems.',
    tag: 'Ongoing Marketing', service: 'ongoing-marketing', read: '6 min', related: 'van-country',
    sections: [
      { h: 'Paid is an amplifier', p: [
        'Ad spend multiplies the conversion rate you already have. If the page converts well, more traffic means more enquiries. If it does not, more traffic means paying to learn that faster. Running ads into an unclear offer is one of the most expensive ways to find out the offer is unclear.'
      ] },
      { h: 'Ready, in practice', p: [
        'Your position is clear enough that the ad copy nearly writes itself. You have landing pages matched to what people searched for, not a generic homepage. Tracking works, so you will know which campaigns produce enquiries rather than clicks. Your follow-up can handle more volume without leads going cold. And there is budget for a learning period, because the first weeks are for finding out, not for judging.'
      ] },
      { h: 'Start narrow', p: [
        'High-intent search before broad social. Match each intent to its own page, never the homepage. Widen once the narrow version is working.',
        'With Van Country we ran the Google Ads strategy alongside email automation once the rebuilt site was converting browsers into bookings. Google Ads conversion rose 2.1×.'
      ] },
      { h: 'When ads can come earlier', p: [
        'One good reason to run ads before everything is ready: testing whether anyone wants a new offer at all. Keep the budget small, accept that it is research, and do not mistake the result for a campaign.'
      ] }
    ],
    inShort: [
      'Settle the position and fix the landing page before you scale spend.',
      'Make sure tracking and follow-up can handle the volume.',
      'Start with high-intent search and matched pages, then widen.'
    ]
  },
  {
    slug: 'agency-vs-in-house',
    q: 'Should you hire an agency or build the function in-house?',
    a: 'In-house wins on context and consistency. Agencies win on range and speed of setup. The honest split is usually agency to build the system, in-house to run it.',
    answer: 'In-house wins on context and consistency; agencies win on range and speed of setup. The honest split is usually an agency to build the system and an in-house team to run it.',
    tag: 'Creative Strategy', service: 'creative-strategy', read: '7 min', related: 'event-weis',
    sections: [
      { h: 'What each is good at', p: [
        'An in-house team knows the business in a way no outsider can: the history, the politics, the customers by name. It is there every day and remembers why decisions were made. An agency brings specialists you would not hire full-time, pattern recognition from many other businesses, and the ability to start at full speed without a hiring process.'
      ] },
      { h: 'The split that works', p: [
        'Use an agency for the work that happens once and needs range: positioning, the identity system, the website, the automation. Make handover part of the brief, with documentation, templates and training. Then let an in-house person or small team run the day-to-day with tools built for them, and bring the agency back periodically for strategy.',
        'Event Weis is the version of this we are proudest of. We created the brand, built the website and a social template system, and trained Cheryl Weis to run her marketing herself from day one. Her marketing spend fell 60%.'
      ] },
      { h: 'Which you need right now', p: [
        'Lean in-house if you produce a high volume of daily output, the system already exists, and speed of small iterations matters most. Lean agency if there is no system yet, projects keep stalling on "what should this look like?", or the gaps are specialist ones like structural design or automation.'
      ] },
      { h: 'Questions to ask any agency', p: [
        'Will you hand over everything you build, in a form we can run without you? Who will actually do the work? What is explicitly out of scope? An agency that is uncomfortable with any of these answers is telling you how the relationship will go.'
      ] }
    ],
    inShort: [
      'In-house brings context; an agency brings range and speed.',
      'Agency builds the system, in-house runs it, with handover in the brief.',
      'Ask any agency whether you can run what they build without them.'
    ],
    quoteFrom: 'event-weis'
  }
];

export const articleBySlug = (s) => articles.find((a) => a.slug === s);
