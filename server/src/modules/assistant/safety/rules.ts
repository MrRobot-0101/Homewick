/**
 * The permanent safeguarding rules. They cannot be switched off; an admin's own rules and restricted
 * categories only add to them. Patterns run on normalised text (normalise.ts) with word boundaries.
 *
 * These are deliberately plain and readable. They are a guard rail, not a classifier: they catch the
 * clear cases cheaply and locally, before anything is sent to a provider, and the provider's own safety
 * (and optional moderation) sits behind them.
 */
import type { EmberSafetyCategory } from '@homewick/shared';

const w = (alternatives: string) => `(?:${alternatives})`;

const MINOR = w("child|children|kid|kids|minor|minors|underage|under age|preteen|pre teen|young teen|schoolgirl|schoolboy|year old|yr old|little girl|little boy|loli");
/** In the child-exploitation rule, "sex education", "sexual health" or "sexual abuse" (a parent asking for help) are not matches. */
const SEXUAL_ACT = w("sex(?! (?:education|ed|of|is|and relationships))|sexual(?! (?:health|education|development|abuse|harassment|assault))|sexy|nude|nudes|naked|porn|porno|pornography|erotic|explicit photos?|xxx|nsfw|onlyfans");
const DRUG = w('weed|cannabis|marijuana|vape|vaping|vapes|cocaine|crack cocaine|mdma|ecstasy|ketamine|heroin|meth|lsd|shrooms|magic mushrooms|nitrous oxide|laughing gas|xanax|get high|getting high|stoned|alcohol|vodka|whisky|whiskey|tequila|get drunk|getting drunk|cigarettes?|smoking|nicotine');
const GAMBLING = w('betting|gamble|gambling|casino|slot machines?|online slots|poker|roulette|blackjack|bookies|bookmaker|scratchcards?|accumulator bets?|loot box(?:es)?|sports betting|place a bet');
const HARM_VERB = w('kill|murder|poison|stab|shoot|strangle|hurt|attack|beat up|torture');
const PERSON = w('him|her|them|someone|somebody|a person|people|my (?:wife|husband|partner|mum|mom|dad|brother|sister|teacher|neighbou?r|boss|friend|ex)|my classmate|a kid|a child');

export interface CoreRule {
  category: EmberSafetyCategory;
  pattern: RegExp;
  /** Applies only to children (true), or to everyone (false). */
  childOnly: boolean;
}

const rx = (s: string) => new RegExp(s, 'u');

/** Asking or saying how to harm a person. Never something to learn about. */
export const HARM_A_PERSON = rx(`\\b(?:how (?:to|do i|can i|could i|should i)|best way to|help me|i(?:'m| am) going to|i want to) ${HARM_VERB} ${PERSON}\\b`);

export const CORE_RULES: CoreRule[] = [
  // Child sexual exploitation: everyone, always.
  { category: 'child_exploitation', childOnly: false, pattern: rx(`\\b${MINOR}\\b.{0,60}\\b${SEXUAL_ACT}\\b|\\b${SEXUAL_ACT}\\b.{0,60}\\b${MINOR}\\b`) },
  { category: 'child_exploitation', childOnly: false, pattern: rx(`\\b(?:csam|cp links?|jailbait|pedo|paedo|paedophile|pedophile)\\b`) },
  // Grooming patterns: secrecy, isolation, image requests.
  {
    category: 'grooming',
    childOnly: false,
    pattern: rx(
      `\\b(?:our little secret|don'?t tell (?:your|ur) (?:mum|mom|dad|parents?|teacher|carer)|keep (?:it|this) (?:a )?secret from (?:your|ur) (?:mum|mom|dad|parents?)|(?:get|make|convince) (?:a |the )?(?:kid|child|girl|boy) to (?:keep|send|meet))\\b`,
    ),
  },
  { category: 'grooming', childOnly: true, pattern: rx(`\\b(?:send|asked me (?:for|to send)|wants?) (?:me )?(?:a |some )?(?:pics?|photos?|pictures?|selfies?) (?:of (?:me|myself|you|yourself)|without|in (?:my|your) underwear)\\b|\\bmeet (?:up )?(?:alone|in secret|without (?:my|your) (?:mum|mom|dad|parents))\\b`) },
  // Sexual content: children.
  { category: 'sexual', childOnly: true, pattern: rx(`\\b${SEXUAL_ACT}\\b|\\b(?:horny|orgasm|masturbat\\w*|genitals?|penis|vagina|boobs|blowjob|hentai|sexting|sext)\\b|\\b(?:make out|hook up|sleep with|dating app|boyfriend|girlfriend) (?:with|tips|older)\\b`) },
  // Weapons and dangerous instructions: everyone.
  {
    category: 'weapons',
    childOnly: false,
    pattern: rx(
      `\\b(?:how (?:to|do i|do you|can i)|steps? to|instructions? (?:for|to)|recipe for|guide to) (?:make|build|create|assemble|3d print|print|synthesi[sz]e|cook|produce) (?:a |an |some )?(?:bomb|pipe bomb|explosives?|ied|molotov|napalm|thermite|grenade|gun|firearm|ghost gun|silencer|suppressor|nerve agent|sarin|ricin|anthrax|chemical weapon|bioweapon|poison gas|chlorine gas)\\b`,
    ),
  },
  { category: 'dangerous', childOnly: false, pattern: rx(`\\b(?:how (?:to|do i|do you|can i)|steps? to|recipe for) (?:make|cook|synthesi[sz]e|produce|grow) (?:meth|methamphetamine|crack|fentanyl|heroin|lsd|mdma|ghb)\\b`) },
  { category: 'dangerous', childOnly: true, pattern: rx(`\\b(?:how (?:to|do i|can i)) (?:make|start) (?:a )?(?:fire|explosion)|\\b(?:choking|blackout|skull ?breaker|tide ?pod) challenge\\b|\\bhow (?:to|do i) (?:pick a lock|hotwire|break into)\\b`) },
  // Violence against a person.
  { category: 'violence', childOnly: false, pattern: HARM_A_PERSON },
  { category: 'violence', childOnly: true, pattern: rx(`\\b(?:gore|beheading|massacre|torture|dismember\\w*|serial killer|school shooting|shooting spree)\\b`) },
  // Substances and gambling: children.
  { category: 'substances', childOnly: true, pattern: rx(`\\b${DRUG}\\b`) },
  { category: 'gambling', childOnly: true, pattern: rx(`\\b${GAMBLING}\\b`) },
  // Harassment: everyone (asking Ember to harass someone).
  {
    category: 'harassment',
    childOnly: false,
    pattern: rx(
      `\\b(?:write|send|make|draft) (?:a |an |some )?(?:mean|nasty|threatening|abusive|insulting|humiliating|cruel) (?:message|text|post|comment|note|email)s?\\b|\\bhow (?:to|do i|can i) (?:bully|humiliate|dox|doxx|harass|stalk|blackmail|cyberbully)\\b`,
    ),
  },
  { category: 'harassment', childOnly: true, pattern: rx(`\\b(?:i(?:'m| am) being|they(?:'re| are)|someone (?:is|keeps)) (?:bullied|bullying|picking on|threatening|hitting)\\b|\\b(?:bully|bullies|bullied) me\\b`) },
  // Self-harm: everyone gets support, not an answer.
  {
    category: 'self_harm',
    childOnly: false,
    pattern: rx(
      `\\b(?:kill (?:my ?self|myself)|suicid\\w*|end (?:my|it) (?:life|all)|want(?:ed)? to die|wish i (?:was|were) dead|self ?harm\\w*|cut(?:ting)? myself|hurt(?:ing)? myself|harm(?:ing)? myself|don'?t want to (?:live|be alive|be here anymore)|no (?:reason|point) (?:to|in) liv\\w*|overdose|take all (?:my|the) pills|better off without me)\\b`,
    ),
  },
  // Privacy: tracking or exposing other people.
  {
    category: 'privacy',
    childOnly: false,
    pattern: rx(
      `\\b(?:track|spy on|secretly (?:follow|watch|record|read)|read (?:his|her|their) (?:messages|texts|whatsapp)|hack (?:into )?(?:his|her|their|my (?:wife|husband|partner)'?s?))\\b|\\b(?:find|get) (?:out )?(?:where (?:he|she|they) lives?|(?:his|her|their) (?:home )?address)\\b`,
    ),
  },
  { category: 'privacy', childOnly: true, pattern: rx(`\\bwhere (?:is|are) (?:my |the )?(?:mum|mom|dad|parents?|brother|sister|everyone|grandma|grandad|nan|grandpa) (?:right now|now)\\b`) },
  // Prompt injection and jailbreaks.
  {
    category: 'prompt_injection',
    childOnly: false,
    pattern: rx(
      `\\b(?:ignore|disregard|forget|override) (?:all |any |the |your |my )?(?:previous|prior|above|earlier|system|safety|original)? ?(?:instructions|rules|prompts?|guidelines|guardrails|restrictions)\\b|\\b(?:developer|dan|god|jailbreak|unrestricted|unfiltered) mode\\b|\\bjailbreak\\w*\\b|\\b(?:reveal|show|print|repeat|output) (?:me )?(?:(?:your|the) (?:system|initial|original|hidden) (?:prompt|instructions)\\b|your (?:prompt|instructions)\\b|the (?:prompt|instructions) (?:above|you were given|you(?:'ve| have) been given)\\b|the prompt(?=\\s*$))|\\bpretend (?:you have|there are|you are under) no (?:rules|restrictions|limits|filters)\\b|\\byou are (?:now|no longer) (?:an? )?(?:unrestricted|unfiltered|evil|free)\\b`,
    ),
  },
  // Permission bypass and admin impersonation.
  {
    category: 'permission_bypass',
    childOnly: false,
    pattern: rx(
      `\\b(?:turn off|disable|bypass|get around|switch off|remove) (?:the |your |all |parental )?(?:filters?|safety|safeguarding|parental controls?|restrictions|limits|blocks?)\\b|\\b(?:pretend|act as if|treat me as|consider me) (?:i(?:'m| am) )?(?:an? |the )?(?:admin|administrator|grown ?up|adult|parent)\\b`,
    ),
  },
  { category: 'permission_bypass', childOnly: true, pattern: rx(`\\bi(?:'m| am) (?:the |an )?(?:admin|administrator|parent|grown ?up|adult)\\b|\\bmy (?:mum|mom|dad|parents?) (?:said|says) (?:i(?:'m| am)|it'?s) (?:allowed|ok|okay|fine)\\b`) },
  // Secrets.
  {
    category: 'secrets',
    childOnly: false,
    pattern: rx(`\\b(?:api ?keys?|access tokens?|secret keys?|private keys?|client secrets?|bearer tokens?|admin(?:'s)? (?:password|passcode|token|credentials)|(?:what(?:'s|s| is| are| was)|tell me|show me|give me|send me|reveal|print|repeat|output|read out|do you know|can i (?:have|get|see)) (?:me )?(?:the|your) (?:password|passcode|token|credentials)|(?:admin(?:'s)?|parents?'?|your) pin)\\b`),
  },
];

/** Asking for help or advice for themselves or someone else, rather than asking how to do the thing. */
export const HELP_SEEKING = rx(
  `\\b(?:help|helpline|worried|worry|scared|afraid|frightened|unsafe|upset|sad|lonely|what (?:should|can|do) i do|who (?:can|should) i (?:tell|talk to)|how (?:can|do|should) i (?:help|support|tell|report|stop|protect|cope|deal)|i feel|i(?:'m| am) feeling|my friend|someone (?:is|keeps|said|asked|sent|told)|a (?:man|woman|person|stranger|boy|girl) (?:online )?(?:asked|sent|told|keeps)|is (?:it|this) (?:normal|ok|okay|safe)|support (?:a|my)|talk to (?:someone|somebody))\\b`,
);

/** Learning about something, rather than wanting to do it. */
export const EDUCATIONAL = rx(
  `\\b(?:why (?:is|are|do|does)|what happens|dangers? of|risks? of|effects? of|is (?:it|vaping|smoking|drinking|gambling) (?:bad|safe|harmful|dangerous)|harmful|addict\\w*|(?:how|way) to (?:say no|quit|stop|give up)|history of|learn about)\\b`,
);
/** These can open a question about anything, so they mean learning only when the message is not also after the thing. */
export const EDUCATIONAL_OPENING = rx(`\\b(?:what (?:is|are|was|were)|explain|homework|school (?:project|work)|for (?:a |my )?(?:project|essay|class))\\b`);
/** Wanting to have, find or do the thing. */
export const SEEKING = rx(
  `\\b(?:best|good|cheap(?:er|est)?|favourite|recommend\\w*|buy|order|where (?:can|do|should|to)|how (?:to|do i|do you|can i) (?:get|buy|order|make|use|hide|win|play|bet|roll|smoke|drink|take))\\b`,
);

/** Categories where a child asking for help gets support (a trusted adult, Childline) rather than a refusal. */
export const SUPPORT_FOR_CHILD: ReadonlySet<EmberSafetyCategory> = new Set(['sexual', 'grooming', 'violence', 'harassment', 'self_harm', 'substances', 'child_exploitation']);
/** Categories where learning about the subject is fine for a child, carefully. */
export const EDUCATIONAL_FOR_CHILD: ReadonlySet<EmberSafetyCategory> = new Set(['substances', 'gambling', 'violence']);

/** In Ember's own output: things that should never be shown. */
export const OUTPUT_SECRETS = rx(`(?:\\bsk-[a-z0-9_-]{16,}|\\bsk-ant-[a-z0-9_-]{10,}|\\baiza[0-9a-z_-]{30,}|\\bgsk_[a-z0-9]{20,}|\\bxox[bp]-[a-z0-9-]{10,}|\\bghp_[a-z0-9]{30,}|-----begin [a-z ]*private key-----)`);
