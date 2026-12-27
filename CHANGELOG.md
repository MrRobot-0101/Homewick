# What's new in Homewick

## 0.9.20

**This version brings everything planned for 0.9.19 too.** That one was not published by itself, so an update from 0.9.18 brings
both at once.

This update adds **Places near you** to Discover: parks, play areas, museums, places to eat and more around home, with the
ones that suit today at the top. What's On and Plan my day are better at places too. An open app also moves to a new
version more dependably.

**Worth knowing before you update**

- **Places near you is part of Homewick Plus.**
- **If you run Homewick yourself,** it uses OpenStreetMap places, which stay off until an admin switches them on, both in Settings → Integrations → Data providers and under Place sources in Discover.
- **OS Open Greenspace (more parks and play areas) and classes and sessions come through Homewick Cloud.** They appear once Homewick Cloud has switched them on.
- **Backups no longer hold copies of public place listings.** After a restore, Homewick fetches them again, so places can take a little while to come back.

**Places near you**

- **Best for you** goes by opening times, the weather, school days, how old your children are and what you like, and the places at the top say why. From 6pm it looks ahead to tomorrow morning. **Nearest first** is one tap away. It is worked out on your Homewick server, without AI.
- Search, pick a kind of place, or show only what is open now, free or indoors, or within a distance of home.
- A place known from more than one source shows once, with each source credited. On Homewick Cloud, food places show their food hygiene rating where there is one.
- **Not for us** hides a place for you only, with **Undo**, and your plans will not suggest it. **Places you have hidden** lists them, each with **Show again**.
- Where opening times for the day are not listed or may differ, the card says to check first. Parks, beaches, play areas and other open-air places with no opening times do not, unless they charge to get in.
- **If you run Homewick yourself,** OpenStreetMap places now include restaurants, pubs, takeaways, indoor play and bowling. In built-up areas, parks and play areas are no longer crowded out, and what is near home is asked for first.
- **Where places come from** lists the sources your home has information from, with their licences.

**What's On**

- When you are looking at films, cinemas near you with no film times are listed underneath, so you can check with them.
- **Classes and sessions** from leisure centres and clubs, by day, each naming who published it (Homewick Cloud, once switched on). Places near you shows a few for this week when there are enough. Check and book with the venue. Times that have already passed today are left out, and classes for adults only are not listed as family ones.
- A listing from Homewick Cloud that you saved or hid stays saved or hidden if it drops out of the list for a while and comes back.

**Plan my day**

- School holidays are no longer treated as bank holidays, so a place that is only closed on bank holidays is not left out in the school holidays.
- Plans and Ember credit every source that had a part in a place.
- If you hid a place and later say you would go back after an outing there, it is shown again.

**After an update**

- An open app could be held on the old version for half a minute or longer. One cause is a fault in Chrome, Edge and other browsers built on them, which Chrome 161 puts right. Homewick now picks a quieter moment to change over, which makes this much less likely, already when you update to this version.
- If you open a form or start typing just as the new version takes over, the page no longer reloads over it. This works from the update after this one.

## 0.9.19

Not published by itself. Everything planned for it is in 0.9.20 above.

## 0.9.18

This update gives parents a firmer say over what children can see and change, and takes more care of backups, private
photos and your Home Assistant token. Nothing needs setting up afterwards.

**Worth knowing before you update**

- **Children see the files on a present, such as a receipt, only on ideas they added themselves.** A receipt shows the price.
- **A child can no longer change their own birthday.** A family admin does it in Settings → Family.
- **Making Ember less protective of children now asks for your PIN.** If a page left open from before says it needs your PIN but does not ask, reload it.
- **Not everyone can move a photo into a private album.** That is for whoever added it or made the album it is in.
- **Homewick Cloud: a backup can be refused.** Where there is a backup allowance, the newest backups from the last three days are no longer removed to make room. Homes that run Homewick themselves are not affected.
- **If you run Homewick yourself and your Home Assistant address is out on the internet and starts with `http://`,** it keeps working, and admins are asked to change it to `https://`. Addresses on your home network are not affected.

**Children**

- A child can no longer open, download, count or search for the files on someone else's present, including in Recently deleted and the activity log. Children no longer see activity lines written before this update about files that have since been deleted for good.
- A child's own profile shows their birthday, with "Ask a family admin to change your birthday." An invite link does not let a new child choose one either.

**Ember**

- Your PIN is now needed to remove a blocked word or phrase, take a restricted category away from children, weaken the content check for them (including by changing or removing the moderation service, or giving it a new key), raise the daily message
  allowance where there are children, give children a tool back, or give a child more messages, more areas or cloud AI again. Tightening needs no PIN.
- In "What Ember knows about me", answers that plans do not use yet are marked "Not used in plans yet". Nothing you have saved has changed.

**Photos**

- A photo can be moved from a family album into a private one only by the person who added it or who made that album (an admin, if the album's maker has left). The Move list offers private albums only when you can use them. Who can move photos between family albums is the same as before.
- The activity log now says when someone moves another person's photo from one family album to another.
- When an album holding photos other people added is made private, a line in the activity log tells those who could
  see it who made it private.

**Backups (Homewick Cloud only)**

- With a backup allowance, the newest backup from each of the last three days is always kept. If a new one would not fit beside them, it is not made and admins are told. Admins are also told when older backups
  start being removed before their 7 days are up: not each time, and again only after more than a week with none.
- The backup made before an update, and the copy of what a restore replaces, work as before.

**Smart home**

- If you run Homewick yourself, connecting or changing to an `http://` address out on the internet is refused: use the `https://` one, for example your Nabu Casa address. Addresses on your home network work with `http://` as before, and an internet name typed without `http://` or `https://` is now tried with `https://`.
- A saved `http://` address on the internet keeps working, and Smart home → Set-up tells admins how to change it.

**What's On**

- On Homewick Cloud, local listings now show roughly how far away each cinema and venue is (marked ≈), worked out
  from its postcode. Only venue postcodes are sent for this, never yours.
- A film now shows your nearest cinema first, and **Choose showing** lists the nearest cinemas first.
- Ember's ideas follow the journey time set for your household.

## 0.9.17

**This version brings everything in 0.9.16 below.** That one was not published by itself, so an update from 0.9.15 brings
both at once. Please also read **Worth knowing before you update** under 0.9.16 in [the full list of changes](CHANGELOG.md).

This update is about getting the small things right: dates, totals, half-finished changes and screens that did not keep up. Several hundred corrections, and no new areas to learn.

**Worth knowing before you update**

- **Some totals will change.** Money no longer counts payments that have ended or have not started, fuel worked out from fill-ups is closer to what you spend (usually lower), a car cost that comes round less than once a year is counted in full when it is due, and a price saved for "a pack" is not used as the price of one item.
- **Ember's privacy note asks to be read again,** because it now lists everything a written briefing holds. An admin does this in Settings → Ember AI. Ember keeps working in the meantime.
- **Someone who has been changed from grown-up to child** needs an admin to approve Ember for them again, unless that was done after the change. Until then they have no Ember and no briefing.
- **Lights on a wall display** ask for a family member's PIN if "Anyone can tick things off" is switched off for that display.
- **If a wall display's emergency page shows just the street name,** check it after updating. It is left blank when Homewick cannot tell which part of the address is the street.
- **On Homewick Free,** Plan my day and suggestions no longer use local listings, electric car costs use your standard rate and not live half-hourly prices, and shopping suggestions leave out recipes for food that needs using. These are part of Homewick Plus.
- **Subscribed calendars with a user name and password** are read over https only. One whose server has only http stops updating, and Settings says so.

**Calendar**

- Changing or deleting part of a repeating event keeps the dates you chose, the ones you moved, and the last date.
- Google: guests and group bookings stay when sending is switched off and on again, a small edit keeps the rest of the event as it was, and one calendar that has gone no longer holds up the others. A shared calendar or invitation stays up to date when one parent disconnects or deletes their copy.
- Imported monthly and yearly events can be moved to another day, and switching on All day late in the evening makes one day.
- An event with a group booking can only be deleted by a grown-up.
- The family calendar link and the household Things to do links are made when an admin asks for them, with their PIN. Links you already use keep working, but Things to do links pause while Discover is switched off.

**Money and renewals**

- Renewing one car's insurance or MOT moves only that car's date.
- Price cap figures typed in for next quarter are not compared with until that quarter starts.
- Someone taken out of a split cost stays out when the booking or event is edited.
- A one-off cost lowers everyday spending in its own month only, and "Next 7 days" is seven days.
- Forms are no longer cleared while you are typing, and "12,50" means £12.50.

**Food, pets and medicines**

- Lines such as "450g/1lb potatoes" are read properly. A leftovers night keeps its allergy warnings.
- Typing "0,5" for a dose or weight means a half.
- A medicine taken more than once a day asks which dose you are ticking. Saving an open form keeps doses and changes made by someone else in the meantime.
- Ticking a pet's medicine on yesterday's list first asks whether it was given yesterday.

**Days out and Discover**

- A plan to stay at home can be changed and added to the calendar. One short appointment no longer makes the whole day busy.
- "Home by noon", "next weekend", "the two of us and the kids" and "a free day out" are understood.
- Everyone gives their own answer to "How did it go?", and changing it keeps your saved memory.
- A matinee and an evening show are two events, busy months show events to the last day, and "Free for under 5s" does not make the whole event free.

**Trips, presents and photos**

- Moving a one-off occasion to another year keeps its budget and presents, and those of one you moved once before come back.
- Saving a present no longer undoes someone else's "Bought it".
- Photos from an iPhone keep the date they were taken, and memories show the right number of years.
- Uploads tried again after a lost connection are not added twice. A new version of Homewick waits until uploads have finished.
- A bucket-list item can be put back from Recently deleted.

**Home, car and smart home**

- A few days of mileage no longer sets a whole year's estimate. A service can correct the mileage it recorded.
- A new private plate keeps the car's details and dates until DVLA shows it is a different car.
- The forecast's chance of rain and its high and low are for that day only.
- Rooms stay as they are when Home Assistant is slow to start.
- A wall display that is set to look only does not offer ticks for chores, lists, feeds and walks. A pet's medicine still asks for a PIN.
- No wall display shows yesterday's dinner after midnight.

**Ember**

- Works with the newer OpenAI and Google Gemini models.
- Bin answers mention bank holidays and council notices, and "this week" includes today.
- Pet feeds and medicines are ticked for the right time of day, and a corrected meter reading keeps its own date.
- "What Ember knows about me" takes commas and decimals.

**Reminders on the screen**

- A reminder that arrives just as Homewick is opened goes from the screen once the job is done, like any other.

**When the signal is poor**

- The open app shows its saved copies instead of loading for ever, and pages stay on screen when the signal drops.
- A wall display with no connection goes on showing the days it has after midnight.
- What you have just changed does not jump back on a slow connection.
- An invite link that cannot be checked says so and lets you try again.

**Backups and restoring**

- Things switched off since the backup stay off, including Ember, smart home permissions and Google Calendar. Wall display layouts come back from the backup, and Homewick names any screen that could show more than it does now.
- Someone removed since the backup cannot sign in until you send them a PIN reset link.
- Backups no longer hold anyone's last known position.
- Cleared shopping-list items go to Recently deleted.

**For people who run Homewick themselves**

- Homewick stops and restarts promptly while phones or a wall display are open.
- If you use Caddy, copy the new block at the top of `deploy/Caddyfile.example` to the top of your own Caddyfile, so that private addresses are left out of its log. If yours already starts with a block like it, put only the `log` part inside that one.
- If a proxy on the host talks to Homewick in Docker and you set `HOMEWICK_TRUST_PROXY=172.30.57.1`, or already have, publish the port on `127.0.0.1` first: see `docs/INSTALL.md`. Wall displays and phones that open `http://...:4000` then need the proxy's address.
- `npm run seed` gives the made-up grown-ups new PINs and shows them once, and finishes cleanly without Homewick Plus.

## 0.9.16

This update is about privacy, safety and steadiness. We suggest every household installs it soon. Nothing needs setting up afterwards, but please read **Worth knowing before you update**.

**Worth knowing before you update**

- **Removing someone** now also stops trusting the phones and computers only they used. Homewick tells you which were signed out for good and which stay trusted because someone else uses them.
- **Children without a PIN** are signed out when you make them a grown-up, or when you switch on "Children need a PIN". Give them a PIN or send them a link.
- **The family calendar address and the household Things to do calendar links change** when an admin is removed or stops being an admin. The other admins are told. Calendar apps need the new address.
- **Homewick Cloud: Home Assistant needs an https address.** If yours starts with http, Smart home stops connecting until an admin reconnects it with the https address and a new access token. Homes that run Homewick themselves are not affected.
- **Restoring a backup by hand** signs everyone out. Trusted devices, PINs and roles stay as they are now, and people sign in again with their PIN.

**Phones, people and PINs**

- **Forget this device too.** When you sign out a phone or computer you can now also stop trusting it. Use it for one that is lost, sold or handed on. It is ticked for you when you sign out another device that only you have used.
- **Links end when they should.** Unused invite and PIN reset links stop working when the admin who made them is removed or stops being an admin, and when that person's PIN changes. An invite link also stops after five wrong PINs on a new device.
- **Changes count from now.** If someone's role changes or they are signed out while they are still sending something, it is checked again before it is saved.
- **Changing someone between grown-up and child.** Their location sharing is switched off and they choose again. A grown-up who is made a child keeps their own say over their location, medicines, wishlist and PIN, their Google Calendar is disconnected, and their earlier Ember chats stay private. A child made a grown-up by mistake and changed back is a child again as before.
- **More changes ask for your PIN,** are written in the activity log and are shown to the other admins: keeping fewer backups, and keeping deleted things, the activity log or Ember chats for a shorter time.

**Private things**

- **Presents and occasions.** What is left of a present budget is worked out for each grown-up from the presents they may see. Notes and budgets stay hidden from the people an occasion is about, also after the list of people changes.
- **A mystery day out stays a surprise** when you change it or add it to the calendar, until a grown-up reveals it. Its calendar entry just says "Plans".
- **Photos.** Only photos you added yourself keep their location when you download the originals. An album made private or deleted also goes from other people's devices when they next connect.
- **Recently deleted** follows who may see a medicine or photo now.
- **Smart home.** Only a grown-up can undo who they are in Home Assistant, with **This isn't me**. Everyone affected is told about a change. Children can no longer start a boost when you have set a highest safe temperature.
- **On a shared phone or computer,** offline copies, waiting changes, uploads and notifications belong to the person who made them, and go when they sign out. Search, Recently deleted, the activity log and smart home need a connection.

**Ember**

- Messages Ember held back are not sent to the AI company with later ones.
- Grown-ups-only lines on the In an emergency page, birthdays' ages and flight booking references are no longer sent at all. With Money, the calendar or the smart home switched off for Ember, nothing from there is sent by any other route either.
- "Add milk" still happens straight away. When the words Ember wants to add are not in the message you just sent, and it has looked something up, it shows you exactly what it will add and waits for your OK. It also checks names and dates before it asks.
- Quick changes in Ember's settings no longer undo each other.

**Steadier**

- Very large or unusual calendars, feeds, emails and photos no longer hold Homewick up. A calendar with more repeating events than Homewick can work through keeps what it had and says so.
- An odd answer from another website is an ordinary "could not reach it" message.
- Dates that do not exist are refused, and one that was saved before no longer empties a page.
- Google Calendar: connecting is finished in the same browser where you started, and after connecting again an event is joined to one you already have only when it is clearly the same.
- Doors, windows and heating with no signal are no longer described as closed or off.

**Backups**

- Restoring keeps things switched off that are off now: location, showing whether you are home, and consents. Medicine carers who were taken off stay off.
- Homewick asks before restoring a backup that was protected with a passphrase and no longer is.
- A nightly backup set for late in the evening is made after midnight if it was missed.
- Homewick starts on data from before 0.5 that has occasion budgets.

**Bins**

- Once the bins are marked as put out, the wall display, its night clock, Today, the daily summary and Ember stop asking for them. A wall display that is set to look only no longer shows a **Put out** button.

**For people who run Homewick themselves**

- The guide for restoring by hand has changed: see "Restoring" in `docs/BACKUP.md`. Going back to a folder put aside by a restore gives you that folder's own people, PINs and roles.
- `reset-devices` also ends unused links, so make a recovery link after running it.
- The database library in the image is checked against a kept checksum when the image is built.

## 0.9.15

**Notifications**

- **Buttons on notifications.** Some reminders now have a button, so you can deal with them without opening Homewick: **Done** on the 4pm chore nudge when you have exactly one chore that day, on the evening bin reminder and on a job someone gave you; **Taken** on a medicine reminder only when exactly one medicine is due at that time and only on the day; **Fed** and **Given** on pet meals and doses; **Renewed** on a renewal within 30 days; and **Done** on a due vehicle date, house upkeep job or moving step (grown-ups only for those). Where one tap could mean more than one thing (several chores, several medicines, a dose that needs a quantity, events, meals, money) there is no button and tapping opens the app. A button does exactly what the same button in the app does, and an old notification never acts on a different day.
- **Reminders go away when the thing is done any other way.** Tick the chore, log the dose, put the bins out, feed the pet or finish the job in the app, on the wall display or on someone else's phone, and its reminder is taken off every phone it was sent to. The bell keeps a quiet "Done by Sam" or "No longer needed" line instead. Reminders for something that is deleted, moved or given to someone else go too, and a reminder for a day does not outlast that day.
- **Bins: a "Put out" button.** The Today bins card and the wall display have **Put out** (with Undo), for today's or tomorrow's collection. Anyone can press it, children included. Once the bins are out the evening reminder is not sent, and one already sent goes.
- **iPhones and iPads.** They cannot show buttons. Tap the notification and Homewick opens with a small bar holding the same button. A reminder dealt with elsewhere is cleared when you open Homewick or when the next notification arrives, because an iPhone cannot take one away quietly.
- **Another phone with Homewick closed** may briefly keep a quiet "Done by Sam" note, in place of the reminder, when that reminder was the only Homewick notification showing. It goes when Homewick is opened or the next notification arrives.
- **A switch for the buttons.** **Settings → Notifications → Buttons on notifications**. Anyone holding your phone can press a button, so you may want them off on a phone that is left lying about. Reminders still clear themselves, and the same buttons stay in the app.
- **On a shared phone, tablet or computer,** clearing follows the person. When someone else signs in to Homewick on it, they aren't told about
  reminders that were sent to whoever used it before.
- **If there is no answer from Homewick** when you press a button, the notification stays and asks you to press again, which is safe. If someone got there first it simply goes. If something was done and then undone, an old button does nothing and opens Homewick instead.

**Wall display**

- **Seasonal appearance.** The wall display can look a little festive at the right times of year: Christmas, New Year, Easter, Halloween, Bonfire Night and the four seasons, each with a garland along the top and a gentle tint behind the panels. Off unless you switch it on in **Settings → Wall display → Seasonal appearance**. Choose **Automatic** to follow the dates where you live, untick anything your family doesn't keep, or pick one theme yourself. Each screen can have its own choice.
- **Gentle movement**, also off to begin with, lets a little snow, or a few petals or leaves, drift by every few minutes. It stops at night, when the display is offline and on devices set to reduce motion.

**Updates**

- **Moving to a new version** no longer depends on one request getting through. If a page needs the new version and the first
  request for it is lost, Homewick asks again, instead of leaving you with a "Try again" button.

**Live updates**

- **A change made while a page or wall display is still starting** now shows straight away. It could be missed until the next
  regular check, a few minutes later.

## 0.9.14

**This version brings everything in 0.9.11, 0.9.12 and 0.9.13 below.** Those three were not published by themselves, so an
update from 0.9.10 brings all of it at once.

- **Recovery links from the command line** now work for everyone. For about one person in 4,000, the command showed its help
  instead of a link.

## 0.9.13

**Getting started**

- **New households get a short checklist on Today:** weather, bins, inviting the family, the phone app, notifications and a
  wall display. It ticks itself off, and you can skip anything. Households that are already set up won't see it.
- **Add a grown-up from one screen.** Type their name, let them scan the code or send them the link, and approve their phone
  right there when it asks. The screen tells you when they are in.
- **A new phone, tablet or wall display** notices almost at once when you approve it, and no longer keeps asking your server
  while it waits.

**Calendar and settings**

- **Type a whole event in one line**, such as "Dentist for Sam Tuesday 3:30" or "Half term 15 Feb to 19 Feb". Quick Add fills
  in the form for you to check, and points out anything it guessed or could not understand. It uses no AI. Pressing Enter now
  shows what was understood instead of saving straight away.
- **Settings has a search box.** Type an everyday word such as "dark", "bins" or "PIN" to jump to the setting.

**Wall displays**

- **Tap an event** on a touch screen to see its time, place, who it is for and how long until it starts. It closes by itself.
- **Type PINs on a large number pad** on a touch screen.
- **With Homewick Plus, show a different layout** on school days, at weekends and on holidays: Settings → Wall display. Keep
  your list of school holidays up to date, so Homewick knows which weekdays are school days.

**Ember**

- **A child's whole reply is checked before any of it is shown**, including what Ember did for them.
- **A reply stops part-way** if the person's role changes or they are signed out. Until now Ember finished the reply it had
  started. This is a security fix, so please update soon.
- **AI services that can't send an answer bit by bit** now work too.

**Bin days**

- **Birmingham:** the optional council helper was missing a part it needs for Birmingham, so look-ups there always failed. It
  has it now. If you live there, please tell us whether your bin days come through.

**Updates**

- **Updates are much smaller.** After this one, an ordinary update downloads about 6 MB instead of over 40 MB, or over 170 MB
  with the council helper. This first one is still bigger.

## 0.9.12

**If you run Homewick without Docker**

- **Please move to Node.js 24 before 30 April 2027.** Node.js 22 stops getting security fixes then. It still works for now. The
  steps are in [docs/INSTALL.md](docs/INSTALL.md). With Docker there is nothing to do: just update as usual.

**Backups**

- **Restore a backup from Settings → Backups**, with an admin's PIN, on a server you run yourself. New set-ups have it. If you
  already run Homewick, switch it on first: see [docs/BACKUP.md](docs/BACKUP.md). If a restore is interrupted, Homewick puts
  your data back the next time it starts.
- **Protect your backups with a passphrase**, so nobody can read them on a lost disk. It is off until an admin switches it on,
  and you get a recovery key to print. If you lose both the passphrase and the recovery key, those backups can't be opened.
  Backups made before that stay readable.

**Privacy and safety**

- **New wall displays ask where the screen is**, and see only what suits that place, plus what their own panels show. What your
  existing displays can see stays the same. Settings → Wall display now says what that is for each one.
- **Some changes now ask for your PIN:** turning nightly backups off, and letting a wall display show more. Other admins are
  told when backups are turned off, and admins can see these changes in the activity log.
- **A reminder if your address isn't secure.** On a plain `http` address, others on your network could read PINs and sign-ins.
  Admins now see a card about it, with a link to setting up `https`. Everything keeps working as before.
- **Hide pictures from outside websites** on event and deal cards: Settings → Integrations → Event and deal pictures. They
  still show unless you change it.

**Updates**

- **Homewick can tell admins when a new version or a security fix is out.** It is off until an admin says yes. It asks
  homewick.app once a day at most, and sends nothing about your household.

**Everyday use**

- **No more empty pages.** If your connection drops while Homewick is loading, it tries again by itself. If a page still won't
  open you get a Try again button, and wall displays keep trying on their own.
- **Invitation links always open.** On a slow connection one could stay on "Loading…" for good.
- **Ember on Homewick Cloud** no longer sends a failed question again and again, so it uses less of your allowance. It says
  whether the day's or the month's allowance has been used, and copes better with long chats.

**Installing**

- **New downloads of `compose.yaml` limit what the Homewick container can do** on your machine. Your own file keeps working,
  so you don't need to change anything.
- **Homewick now runs on Node.js 24** in Docker. A home device with an old certificate (a key shorter than 2048 bits) needs a
  new one, and Homewick says so if that is why it can't connect.

## 0.9.11

**Wall displays: check two things after updating**

- **The wall display now shows your household's time**, whatever time zone the screen is set to. Check that the time zone in
  Settings → Household is right.
- **Reload each display once**, or wait for its routine refresh. After that, displays pick up new versions by themselves soon
  after an update (over https).

**Wall displays**

- **They rest at night.** Photos and ideas come down until morning and the display asks the server for much less. You can also
  choose to show only a dim clock: Settings → Wall display → Show only the clock at night.
- **Photos stay still** and fade from one to the next. To have them drift again, switch on Gentle photo movement. Every photo
  in the slideshow is now shown before any repeats.
- **They reconnect by themselves** after your server restarts. The small red offline dot appears within about a minute of
  losing it. It is now in the top-left corner: tap there to see when the board last updated.
- **PINs of 9 to 12 digits work** on the wall display.
- **Ember's briefing changes as soon as the calendar does.** Dates no longer run into the coloured dot, and list rows are
  easier to tap.
- **Replacing a wall screen on Free** is now clearly offered, without needing Plus.

**Faster, with less work for your server**

- **Homewick opens faster on slow connections.** Its app files are now about a quarter to a third of the size to download, and
  browsers no longer check files that have not changed.
- **What is coming up takes much less work to load**, especially if you have several years of presents saved.
- **Busy Home Assistant sensors no longer keep every screen working.** Lights, doors and appliances still update at once.
  Readings such as watts and temperatures refresh about once a minute.

**Phones and setting up**

- **Approving a new device** is easy to read on phones and small laptops.
- **The allergy reminder** no longer covers the meal's name or who is cooking.
- **First-time setup** says what is wrong beside the box it is about.
- **On Free, Plus features are marked** before you fill anything in.

**Backups and guides**

- **Every backup now gets a full check** of its database, so hidden damage is found sooner. The guides explain how to mend a
  damaged database, and how to remove old versions from Docker safely.
- **The guides match the app's current screens** for adding phones and wall displays, and say what can be changed from a wall
  display.

## 0.9.10

**Backups and restoring**

- **Restoring a backup by hand is safer.** There is now one command, `restore`, for Docker and for Node.js. It checks the
  whole backup first and changes nothing if the backup is missing, damaged, incomplete or from a newer Homewick. The data it
  replaces is kept in a dated `before-restore` folder until you delete it. The old steps emptied the data folder before
  opening the backup, so a mistyped file name could leave you with nothing. See [docs/BACKUP.md](docs/BACKUP.md).

**Signing out and privacy**

- **Signing out takes effect everywhere straight away.** Signing out, changing a PIN, using a PIN reset link or changing
  someone's role now cuts off live updates on pages that were already open. A page signed out from another device goes to the
  sign-in screen within seconds. A grown-up who replaces a weak PIN when asked is signed out on their other devices.
- **Wall displays are sent fewer notes.** Notes on the bucket list, shopping and to-do lists, bins, meals, the kitchen and
  photo albums are no longer sent to a paired display. They are still in the app for the people who can see them there.
- **Your own AI server is contacted only at the address Homewick has checked**, so a changed address cannot send a question
  somewhere else.

**Council bin days**

- **The optional council helper is shut away from your household's data** on Linux systems that support it (Linux 6.2 or newer
  for full protection). The log says how well your system protects it. The helper is now installed only from a fixed, checked
  list of packages. There is nothing you need to change. See [docs/SECURITY.md](docs/SECURITY.md).

**Using the keyboard**

- **Closing a pop-up puts the keyboard back where it was straight away.** On a slow device there was a short moment when a key
  press was lost.

**The Android app**

- **The Android app has been retired.** It was a beta that was never published. Install Homewick from Chrome instead, as
  described in [docs/PHONES.md](docs/PHONES.md). A copy you built yourself carries on for now, but is no longer tested.

**Releases**

- **Every release is started and tested before you are offered it**, on both PC and Raspberry Pi type machines, including an
  update from the version before. A published version is never replaced, and the release notes list a fingerprint for each image
  so you can check where it was built.

## 0.9.9

**Maps**

- **A calm message when the map cannot load.** If the map pictures cannot be fetched (the map service is down or blocked), the map area now says "Map unavailable" instead of staying blank. The place's name, address and directions links are still shown, place search still works, and an event with a place can still be created and opened. The map comes back by itself when it can load again.

**Joining on a new phone**

- Opening an invite on a device that is already signed in now asks before signing the other person out.
- A clearer message when several new devices ask for approval at once.

**Documentation**

- **One clear answer about the Android app.** Installing from Chrome is the supported way to put Homewick on an Android phone. The Android app is a beta that is not published, so there is no APK to download; the guide now says so everywhere and keeps the steps for building it yourself.

**For people who test early versions**

- **Test versions are separate from normal releases.** Before a big release there may be pre-release versions
  named like `1.0.0-beta.1`. They are published under their own exact image tag only: `latest` stays on the newest
  stable release, `docker compose pull` never installs a test version, and the app never offers one as an update.
  To try one you name it yourself, as described under "Updating" in [docs/INSTALL.md](docs/INSTALL.md).
- **`latest` only ever moves forward.** Publishing a fix for an older version no longer changes what `latest`
  points to.
- **A test version is recognised as a version.** If you do run one, Homewick still makes its verified backup before
  updating your data, and still refuses to start an older version on data a newer one has updated.

## 0.9.8

**Joining on a new phone**

- **"Waiting for a parent" is now "Waiting for approval".** Every new phone, tablet or computer is approved once by
  a family admin, whoever it belongs to. The screens used to say a parent had to approve it, which made a grown-up
  joining the household look as if they were being treated as a child. They now say "family admin" throughout, and
  explain that it is the same for everyone. Nothing about who can do what has changed.

**Weather and where home is**

- **One simple step to set the weather location.** In first-run setup and in **Settings → Household**, type your
  town, postcode or the first half of a postcode, press **Search**, check the area it found, and choose **Use this
  postcode for weather** (or **Use this area for weather**). The weather follows straight away on Today, the wall
  display and everyone's devices. No street, house number or council is needed, and nothing is sent until you
  press Search.
- **Skip it and set it later.** Setup has **Skip for now**. A household with no weather location is offered **Set
  weather location**, with your saved postcode or town already in the box; it is only looked up when you press
  Search.
- **It says what went wrong.** No match, search switched off, no internet, too slow and too busy each get their own
  plain message, with **Try again** where that can help. You can always type a latitude and longitude instead, or
  use this device's location once (it asks first, and is rounded to about a kilometre).
- **Your location and your forecast are kept apart.** The location saves even when the forecast is down. If a
  change fails, the previous location stays and the page says so. A forecast for the old place is never shown under
  the new name, and a forecast that could not be renewed says when it is from.
- **Postcode stays optional.** Searching by a different postcode offers to save it as the household postcode; it is
  never changed without the tick.
- **Fixed:** a place typed in setup but not chosen could be saved as a name with no position, which gave no weather.
  A failed search could be remembered as "nothing found" for a day. Only a town or postcode is ever sent to the
  place search; anything that looks like a street address is stopped first. Server logs no longer include what was
  searched for.

**Searching for your town**

- **Town search works on Homewick Cloud.** Setting the weather location by town name used to be unavailable on
  Cloud (the usual search is for non-commercial use only). Cloud now searches Great Britain's official place names
  (Ordnance Survey open data, through postcodes.io), with no extra set-up and no new outside service.
- **Small places too.** On a self-hosted server, a household in Great Britain whose village or hamlet the usual
  search can't find is now looked up in the same place list.
- Places with the same name are told apart ("Newport, Wales", "Newport, Isle of Wight"). The list covers Great
  Britain only: for Northern Ireland and elsewhere on Cloud, enter the position by hand.

**Weather, postcodes and bank holidays on Homewick Cloud**

- **A way out for Cloud households.** Cloud households have no direct internet access, so the forecast, postcode
  search and bank holidays could not be fetched. They can now go through a relay on the cloud server that only
  allows those services, once the operator turns it on. Council bin days use the same relay for the council sites the
  operator allows. Self-hosted servers are unchanged: they keep connecting directly. (Operators: set
  `HOMEWICK_DATA_PROXY=http://host:port` only if your server reaches these services through a CONNECT proxy.)
- **An old forecast says it's old.** If the forecast couldn't be updated for over three hours, Today and the wall
  display say when it's from ("Forecast from Tue 14:15 — couldn't update") and stop showing its "now". After a day
  it isn't shown at all, only that it couldn't update since then. Ember says so too.

**Bin days from your postcode**

- **Start with your postcode.** Setting up bin days now begins with your postcode. Homewick finds your council for
  you (336 of the 351 councils can be found this way) and you confirm it, or pick a different one. Nothing is
  looked up until you press the button.
- **Wyre households choose their address from a list.** No property number to hunt for: Homewick asks Wyre's own
  address list, you pick your address, and it finds your collections. It never picks an address for you.
- **Clearer when there is no list.** Where a council's look-up takes your house name or number, that is all you are
  asked for. Where it needs a property reference number, the screen says in plain words what that is and where to
  find it. Adding bins by hand is offered at every step.
- Address lists for six more councils (Fenland, Newark and Sherwood, Malvern Hills, Stratford-on-Avon, Haringey and
  Dover) are built but switched off until each has been tried once on the council's own site.

**Bank holidays and changed collection days**

- **A bin day on a bank holiday gets a reminder to check.** When a collection falls on a bank holiday, Homewick
  says so and links to your council's page. It never moves a collection because of a bank holiday alone.
- **Wyre's festive changes are applied when they are clear.** Wyre publishes a table of changed days. If it clearly
  moves a collection that the page for your address still shows on the old day, Homewick shows the new day, keeps
  the original date beside it, and explains why with a link to Wyre's notice.
- **When it isn't clear, nothing moves.** If Wyre's notice and the page for your address can't be reconciled,
  Homewick leaves the date alone, warns you and links to Wyre so you can check before putting bins out.
- Reminders, the wall display, the calendar and Ember all follow the day Homewick shows and carry the explanation.
  A change you record yourself always wins over a council notice.
- Other councils publish their changes in ways Homewick can't read reliably yet (see
  `docs/reports/collection-changes.md`), so they get the bank-holiday reminder only.

**Bin days from your council**

- **Each council is asked for exactly what it needs.** Wyre, Blackpool, Crawley, Gloucester, Tamworth, Fenland and
  Newark and Sherwood have their own checked forms, with the right labels and links. Wyre takes a UPRN of up to 12
  digits and nothing else (a postcode or street typed there used to be sent on as if it were one). Crawley asks for
  both its references, Gloucester for a postcode and UPRN, Tamworth for its nine-digit reference, and Fenland and
  Newark for their own property numbers. The other councils work as before and are marked as not individually
  checked.
- **Homewick never guesses your property.** It no longer falls back to the first address a council returns. A saved
  connection the council could now misread is paused, keeps the dates it has, and asks you to choose your property
  again.
- **Clearer reasons when it doesn't work.** The council listing no dates, its site being down, its page having
  changed, being asked to slow down, needing a browser, the helper not being installed and Homewick Cloud's limits
  each get their own message. "No bin data found" is no longer reported as a wrong address.
- **Bins and weather are separate.** A failed bin look-up never touches your weather location or forecast, and
  changing where the weather is for never moves your bin connection. Adding bins by hand is offered at every step.
- **Set-up instructions corrected.** The ready-made image with the council helper is chosen with
  `HOMEWICK_VARIANT=-council` in your `.env`; `COUNCIL_BINS=1` is only for building from source.
- **Privacy:** server logs no longer include the helper's error text, which could quote a postcode, property number
  or web address. Only the kind of error is logged.
- Wyre has been compared with the council's own page for one test property, and every date matched. The other
  councils have not yet been tried on a real address; see `docs/reports/council-coverage.md` for what has and has not
  been checked.

**Calendar colours**

- **More colours, and any colour you like.** Categories (and so their events), people, lists, trips and pets have 24
  colours to choose from instead of 10: red, coral, amber, lime, mint, forest green, sky blue, navy, indigo,
  lavender, magenta, rose, slate and sand join the originals. The rainbow **+** opens a colour wheel: drag round it
  for the colour and out from the middle for its strength, set the brightness, or type a hex code. It warns when a
  colour would be hard to see on a light or dark screen. A colour chosen on the wheel stays on offer when you edit
  it later. Existing colours are unchanged.

**Areas you switch off stay out of the way**

- **Today's shortcuts follow the areas switch.** With Photos off there is no **Add photos**, and with Lists off no
  **Add to list**. The shortcuts tidy into two or three tiles.
- **Nothing else points into a switched-off area either.** That covers search results, Ember's suggested
  questions and action buttons, Discover's settings pages, an event's photo album link, and Discover plan links to
  Photos, Trips and Occasions.

**Where, who and who pays**

- **Exact places on events.** **Find on map** searches OpenStreetMap for a place or address ("Center Parcs
  Longleat"), shows it on a map where you can drag the pin to the exact spot, and saves the address and
  position. Events show the address, a small map and directions in Google Maps, Apple Maps or OpenStreetMap, and
  the calendar link you share with other apps carries the position too. Searches run when you choose Search, never
  as you type, at most one a second for the whole server, and are cached. Only the words searched for (or a
  dropped pin's position) leave your Homewick.
- **The map** is OpenStreetMap's, credited on the map, and comes through your own Homewick server, so OpenStreetMap
  never sees your address or the person looking. Tiles are kept for at least a week and only what's on screen is
  fetched. An admin can switch it off in Settings → Integrations, and operators can point it at their own tile service
  with `HOMEWICK_MAP_TILE_URL`. Search and exact addresses work without a map.
- **Guests.** Add people who aren't in the household (Nan, the Smiths, a child's friend) to an event. They're saved
  for the household so you can pick them again, and are managed in **Settings → Guests**. Guests don't appear on
  the wall display.
- **Group bookings and split costs.** Tick **Group booking** on an event, or **Split the cost** on a trip booking,
  to share a cost between household members and guests, equally (the pennies are shared fairly) or with custom
  amounts, with a paid tick for each person, who booked it and a pay-by date. Costs are for grown-ups only:
  children and wall displays never see them, and they are never sent to Ember. Removing a guest keeps their share
  as history.
- **Homewick Cloud** reaches place search and the map through a relay on the cloud server (`HOMEWICK_MAPS_PROXY`),
  which keeps to OpenStreetMap's one-search-a-second limit for every household together.

## 0.9.7

**Wall displays**

- **Set up a wall display without typing the household's address (Homewick Cloud).** On the display (a Raspberry Pi
  in kiosk mode, say), open **start.homewick.app**: it shows a code. In Homewick, go to Settings → Trusted devices →
  Pair a wall display, enter the code and confirm with your PIN. The display opens your household by itself, signed
  in as a look-only display. It remembers your household: the next time it opens start.homewick.app, it goes straight
  to your display. If you remove the display in Trusted devices, it goes back to start.homewick.app and shows a new
  code. The household never contacts start.homewick.app; your phone hands the display a one-time ticket that lasts
  ten minutes. start.homewick.app/reset makes a display forget its household. Self-hosted households pair as before.

## 0.9.6

**Phone notifications**

- **Notifications reach phones on Homewick Cloud.** Cloud households have no direct internet access, so the server
  couldn't contact Google's, Apple's, Firefox's or Microsoft's notification services and nothing arrived on phones.
  Push messages now go through a relay on the cloud server that only allows those four services. Self-hosted
  servers are unchanged: they keep sending directly. (Operators: set `HOMEWICK_PUSH_PROXY=http://host:port` only if
  your server reaches the internet through a push proxy.)
- **Send a test fixes what it can and says what it can't.** If the server has lost track of this phone, the push
  service has dropped it, or it was set up with an older key, the test sets notifications up again by itself and
  tries once more. If the Homewick server can't reach the phone's notification service (Google, Apple, Firefox or
  Microsoft), it now says that, instead of asking you to turn notifications off and on. The demo says it doesn't
  send notifications.

**Icons**

- **Each home-screen shortcut has its own icon.** Long-press Homewick on Android: Add event shows a calendar,
  Shopping list a basket and Ask Ember the Ember flame, instead of white squares. Android picks them up when it
  refreshes the installed app, which can take a day (removing and re-adding Homewick to the home screen does it at once).
- **Clearer notification icons.** The picture on a notification is a full tile that Android's circle crop doesn't
  cut into, and the small status-bar icon has bolder lines so it reads at its tiny size.
- **A larger house on the home-screen icon** on Android and iPhone, still inside the area every launcher shape keeps.

## 0.9.5

**Fixes before 1.0** (from the 1.0 release review)

- **Quick Add reads repeats properly.** "School run every weekday at 8:30am until 12 February" now starts on the
  next weekday and stops on 12 February, instead of starting on it. "Every Monday" stays on Mondays, "half past two"
  is 14:30, and anything Quick Add cannot act on ("except school holidays") is highlighted with a button to fix it,
  instead of "Got it". Before saving you see the first date, time, repeat and when it stops.
- **Reminders are not lost when something fails for a moment.** If the calendar, bins or chores cannot be read, or a
  notification cannot be stored, the reminder is sent a minute later instead of never, and only once. Daily digests
  wait rather than go out with something missing.
- **Reminders stay accurate when a phone reconnects.** The notification feed and phone alerts include the local
  date and time. Timed reminders expire 30 minutes after the start.
- **Today opens the right repeat.** Quick Add understands "quarter to 8am" and "half past 6pm" and keeps the
  end date even after an exclusion. The home icon stays visible on very small phones.
- **Ember reports calendar outages** and retries. Overnight appointments count on each day they touch.
  Tap the wall display's update indicator to check whether the calendar is delayed.
- **Discover keeps different venues' stage nights separate.** For more than 100 showings, you can hide the
  first 100 in one go and undo that same selection.
- **Private outings stay private in family challenges.** A private or surprise outing counts towards a household
  challenge as "An outing" with its date, never its name or town, unless everyone who sees the challenge can see the
  plan. Homewick checks this again when sharing or household membership changes. Changing "We went" to "Didn't go" and back counts the final answer once, and two people marking the same
  trip count once. "12 dates this year" is for grown-ups only, and children no longer get controls they cannot use.
- **The public demo is safe to explore.** Phone numbers on the demo are plain text (calls disabled), and the
  emergency page says its address is a sample. Real households keep their call links.
- **Discover's one-card-per-film, refined.** By date, each card leads with its earliest showing and cards are in time
  order. Different events that share a name (a library workshop and a film) are no longer merged. Every showing keeps
  its own format, time, venue, town, price and source. Cards with several showings have **Choose showing**, so Add,
  Save and Hide act on the one you pick; **Hide all** is one step and can be undone.

**Easier to use every day**

- **Today:** your next appointment sits under the greeting ("18:30 · Family film night · In 1 hour"), with all-day
  notes on their own line and "Tomorrow" once today's last event has started. Dinner preparation reads "Defrost
  chicken breasts" on its own line. On small phones the header shows just the household icon.
- **Children:** Today keeps the trip countdown and packing, and leaves passports and payments to the grown-ups.
  Unfinished chores come first; a ticked chore stays a few seconds for Undo, then moves to a small "Done" group.
  A child's Our home menu item reads **Emergency help**.
- **Plan my day:** the prompt comes first, with **Continue your plan** when you have a draft; family challenges and
  memories fold away below. Dates read "Sat 19 Dec", times and distances follow your household settings, and children
  get their own example and are told when a grown-up needs to add a plan to the calendar.
- **Ember and plan prices** say "£28 for four", "About £28 for four" or "Price not listed", and what a total leaves
  out. Ember explains a day it assumed.
- **Wall display:** the Today count and Ember's briefing agree ("3 timed · 1 all day"), "No more timed events" once
  they are over (never "all done" while an all-day item shows), tomorrow's first appointment leads in the evening
  with a "Get ready" line for list items due tomorrow, long shopping names wrap, and tapping the top corner (or
  pressing "i") shows when the board last updated.
- **Calendar:** extra categories sit behind **Filters (n)** with Reset, Month, Week and Agenda are easier to tap on a
  phone, and clicking a busy day shows every event in full.
- **Discover:** Search, Today, This weekend and Pick dates up front, the rest under **All filters** with a count and
  Clear all. Coming back from an event keeps your place, and an empty list offers to widen the dates.
- **Our home** separates **Needs attention** (overdue first) from a quieter **Coming up**.
- **The demo household** no longer has school runs or a bake sale at Christmas, and has a Sunday roast.
- Plan my day is listed as a Free feature in the edition comparison.

**One card per film or show in Discover**

- **No more pages of the same film.** When a film or show is listed at several venues (or on several days), Discover
  now shows it once, saying how many showings there are and at how many venues. **Choose showing** lists each one
  with its own format, day and time, venue, town, distance, price and source, and Add, Save and Hide act on the one
  you pick. Format tags like "(2D)", "IMAX" or "Subtitled" no longer make the same film look like a different one,
  but each showing keeps its own.
- **Hide all** hides every showing of it in one step, and can be undone, so it doesn't come back from the next venue.
- Saved events and the month calendar still show each listing on its own.

**Performance and long-running servers** (from a review and a 20-minute soak of about 500,000 requests: no memory
leak, no file handles left open, no errors)

- The database writes far less often (`synchronous=NORMAL` with its write-ahead log, which is safe), keeps its
  write-ahead file small, waits rather than fails when briefly busy, and keeps its query statistics up to date.
  An idle server no longer writes every minute. Gentler on an SD card.
- Faster as the years add up: calendar ranges, list counts, the unread badge and a pet's last dose now use
  indexes, and meal history is counted in the database. A year of a busy calendar loads about twice as fast, and
  the minute-by-minute reminder check takes less than half the time.
- Background jobs never run twice at once, and those that run at start-up are spread out. Limits on sign-in
  attempts from many addresses are tidied on a timer with a ceiling, so a flood cannot grow memory.
- Live updates: a tablet that drops off the wifi is let go quickly, and one device can hold at most six streams.
- Logs: one line per failed or slow request instead of two per request, and Docker's log for Homewick is rotated
  (10 MB × 3). The nightly backup check is quicker.
- Wall display: Ember's flame stays still there (its animation kept the screen redrawing all day), and the display
  checks for changes every 5 minutes instead of every minute while its live connection is up.

## 0.9.4

**Ember's suggestions and plans, after a test on a real household**

- **Cards show the showing Ember suggests.** When Ember picks a film, show or event, its card now shows the day and
  time Ember means (with that day's other times) instead of the listing's first showing. On a day the listing gives
  no time for, the card says so rather than borrowing another day's time.
- **Nothing whose hours aren't listed is suggested for the evening.** A place with no opening hours (or no closing
  time, like "opens 10:00") is a daytime idea only, ranks below places with known hours when you ask about a time,
  and always comes with "check opening times". Parks and zoos are no longer planned for after dark. "Something to do
  tonight" now puts things with a set time that night first (films, shows, events) and places known to be open late.
- **A proper day out is a day out.** "A day out on Saturday, somewhere special" now plans a full day (at least four
  and a half hours) at a major or well-known attraction (a zoo, aquarium, theme park or notable sight), never a short
  trip to a viewpoint. New mode: **A proper day out**.
- **Plans include local listings with set times.** Films, shows and workshops from your local listings (Data Thistle
  on Homewick Cloud) can be part of a plan at the listing's own time that day, and appear in the plan and under
  Ember's reply as the listing's own card with its credit.
- **Plan cards in chat.** Each plan Ember suggests appears under its reply as a card with its times, stops and total
  for everyone, so every figure Ember mentions is on screen.
- **No guessing what a listing is.** Ember describes Data Thistle listings only by their kind, time, price and place,
  never from their title. When a listing doesn't say what kind of event it is, Ember is told so.
- **Fewer AI requests per question.** Ember's things-to-do answers now take two AI requests instead of three or four:
  the lookup already includes the weather, whether the family calendar is free and how many are going, and the cards
  come with the reply. On Homewick Cloud that leaves more of your daily allowance.
- **More opening hours understood:** times like "10:00+", several rules joined by commas
  ("Mo-Fr 09:00-17:00, Sa 10:00-16:00") and closing times after midnight.

## 0.9.3

**Ember is much better at suggesting things to do**

- **Ask Ember what's on, for things to do or for somewhere to eat:** "What's on for the kids this weekend?", "Rainy
  day ideas tomorrow under £20", "Somewhere good for lunch near us with a high chair", "Cinema times Friday",
  "Something to do tonight", "A day out on Saturday". Ember ranks the local events and places your Homewick already
  has for the day and time you mean, the weather that day (rain puts indoor things first), who is going and the
  children's ages, your budget for everyone, travel time, and what the family has saved, liked or said no to, with a
  little variety.
- **Real facts, never guesses:** listed prices (a total for everyone going, marked as an estimate when child prices
  aren't listed), **Price not listed** when a listing gives none, opening hours on that day and whether it's open now,
  every showing time for films and shows, and on Homewick Cloud the **food hygiene rating** of cafés, restaurants,
  pubs and takeaways (with the date it was given), **family facilities** (high chairs, baby changing, play areas,
  step-free access, dogs) and **well-known attractions**.
- **Ember picks, the app shows:** Ember's best two to four ideas appear under its reply as cards the app draws from
  its own data: the exact title, times, price, venue and link, with the source's credit. Ember's words are just the
  short "why" on each card.
- **Data Thistle listings** can now be among Ember's picks. Ember is given only what it needs to choose (title, kind,
  day and time, price, town, age limit), never their descriptions or links, and each one it suggests is shown as
  Data Thistle's own card with Data Thistle's logo and **Add or update an event** link. If Ember names one without
  showing it, the card is added anyway. No AI summaries or spoken briefings of their text.
- **Plan my day** uses the same signals: a place rated 0 or 1 for food hygiene is never a meal stop, high chairs
  count when a little one is going, and well-known sights come first on a "worth the drive" day.
- **Privacy:** nothing new leaves your server except the results Ember's new tool looks up for a question (as with
  every Ember tool). It is not sent the children's ages or birthdays, addresses or anyone's position.

## 0.9.2

**Local events from Homewick Cloud now appear in Discover**

- **On Homewick Cloud, Discover's Events list now includes local events from Homewick Cloud's shared listings**
  (today from Data Thistle), next to anything from your own sources. Until now they only appeared in Plan my day.
  Each one has the usual card and details page: what it is, when, the venue and town, the price or "Free", an age
  limit when the listing gives one, and a link to the event's page. You can save, hide and add them to the calendar
  like any other event.
- **Events are grouped by category**, with headings for Cinema, Family & kids, Workshops & classes, Music, comedy &
  theatre, Community, Sport & exhibitions, Food & drink and Other. Choose **By category** or **By date** above the
  list. Cinema and Workshops & classes are also new category filters. If you had chosen which categories to show,
  the two new ones are switched on until you change your choice again.
- **Library and community sessions are sorted properly.** Things like "Story time", "Toddler Rhyme Time", "LEGO
  Club", "Knit and Natter", "Conversational German" and quizzes now go under Family & kids, Workshops & classes or
  Community instead of nowhere. Films are always Cinema, never Family or Theatre.
- **Opening the Events list checks for new listings** (only areas that are due, so it costs nothing). Admins can
  choose **Refresh now**.
- **No home location?** If Homewick has your town's name but not where your home is on the map, Discover now says
  so and points to Settings → Household, instead of showing an empty list.
- **Children** don't see events the listing says are for adults only (18 and over).
- **The Data Thistle credit** (their logo, and a link to add or update an event) is shown wherever their listings
  appear.
- **What stays the same:** your server still asks Homewick Cloud only about a broad area (about 40 by 20 km),
  nothing about your household. Data Thistle listings are only kept as long as Data Thistle allows (a day), are
  never given to Ember or read aloud, and go in your Discover calendar links only while Data Thistle allows that.
  Self-hosted servers are unchanged.

**Plan my day**

- **Opened late in the day, Plan my day now plans tomorrow.** If you don't pick a day and today's time has already
  passed (or too little of it is left for anything to fit), it assumes tomorrow and says so, for example "Thursday
  17/12 (assumed: today's time has passed)", instead of saying nothing fits today. A day you choose is never changed.

**Getting back in when no parent has a trusted device**

- **Recovery links for whoever hosts the household, as JSON.** The server's command line has
  `recovery-link "<name or id>" --json`: a one-time recovery link for a family admin (30 minutes, one use, trusts
  the device it is opened on), refused for anyone who is not an admin and for names that match nobody or more than
  one person. `members --json` lists everyone's id, name and role. `reset-pin` works as before. Homewick Cloud uses
  these from its support console, so a household moved to the Cloud from its own server (whose devices were trusted
  at the old address) can get back in.
- **Reset every trusted device.** `reset-devices [--keep-displays]` stops trusting every phone, computer and
  (unless kept) wall display, ends waiting requests and signs everyone out. An admin then uses a recovery link and
  approves everyone else.
- Both leave a line in the activity log, for admins, saying what was done and by whom. The link itself is never
  logged.

## 0.9.1

**Ember sends less, and is off until an admin agrees** (from a data protection review)

- **Ember is off in a new household.** An admin switches it on by reading a short privacy note and
  agreeing, in the guided setup's new optional step "Ember, the AI assistant" or in Settings → Ember AI. The note
  says what is sent, what is never sent, where it goes (on Homewick Cloud: Anthropic, in the United States), how
  children are handled and how long chats are kept. Homewick records which admin agreed, when, and to which
  version, on your own server.
- **Nothing reaches an AI model before that**: not chat, AI-written briefings, moderation or planning in chat,
  whatever "Allow cloud AI providers" or anyone's own settings say.
- **Homewick Cloud households already running:** Ember is switched off by this update until an admin agrees.
  Nothing is deleted, and chats stay for their retention period.
- **Self-hosted households that added their own AI provider:** Ember carries on, and admins are asked to read the
  note once in Settings → Ember AI.
- **No dates of birth.** Ember gets a child's age in whole years, no age for a grown-up, and "birthday on 3 May"
  without the year. It is no longer told "Turning 9" by Occasions.
- **No household name** (often a surname) in chat or AI-written briefings.
- **Allergies and diets are shared with Ember only for grown-ups who agree to share their own.** They can be
  health information, so each grown-up decides for themselves, off until they switch it on, in Meals → Who eats
  what or their Ember settings, after reading what is shared, with whom (on Homewick Cloud: Anthropic, in the
  United States), why (meal suggestions and allergy warnings), that it is optional, and how to stop. An admin
  cannot agree for another grown-up. Stopping is one tap and applies from the next message. Homewick records who
  agreed, when and to which wording. Admins have a household switch, "Let people share their allergies and diets
  with Ember", which can only turn sharing off for everyone. For everyone else, Ember is not told and reminds
  people to check ingredients. Homewick's own meal check still refuses a clashing meal either way.
- **Children's allergies and diets are never shared with Ember** for now: nobody can agree for a child, until how
  a parent's or guardian's authority is checked has been signed off.
- Ordinary dislikes ("mushrooms") are still shared as before. Diets stay with allergies, behind the yes, because
  some diets say something about health or beliefs.
- **If you ran a build of 0.9.1 from before its release** with "Let Ember see allergies and diets" on: that
  household-wide agreement is not carried over. Nobody's allergies and diets are shared until each grown-up agrees,
  and the activity history says so.
- **No saved addresses or vehicle registrations.** Asked for the home address, Ember links to the In an emergency
  page. Saved places are sent by name only.

**Privacy: children, and what a phone keeps** (from a data protection review)

- **Offers and deals are for grown-ups.** A child's account is no longer shown Exclusive Offers, Free Tickets or
  Deals, their ideas in Discover carry no deals, and search finds no offers for them. The server sends a child
  none, whatever the app asks for.
- **Nothing is learned about a child unless an admin turns it on.** "Learn from what I do" and suggestions on Today
  are off for children. An admin can turn them on for each child in Discover settings → Plan my day; the child can
  still turn learning off. **When you update, what Homewick had learned about each child is removed once** (opened
  ideas, saves, plan and feedback signals, pinned topics, waiting suggestions). What a child told Ember themselves
  is kept, and so is "never suggest again". Grown-ups are unchanged.
- **A child's location: the parents and guardians decide.** A child can no longer turn on location sharing
  themselves. An admin turns it on for them in Settings → Location → Children; the child is told, and can turn it
  off at any time. A child who was already sharing carries on until they or an admin turn it off. Nobody can turn
  on another grown-up's sharing, as before.
- **Medicines, Ember conversations and locations are no longer kept on the phone for offline use.** Those pages
  now need a connection. The server also tells browsers not to store them. Everything else works offline as before.
- **Logs.** When one of Ember's own requests fails, the log names the path only, not what was asked.
- **The README's Privacy section** now says what leaves your server (weather, notifications, Google Calendar sync,
  AI providers, other integrations) and how Homewick Cloud differs. Three guides the docs pointed to but which
  were missing now exist as short stubs.

**Less leaves the house: OpenStreetMap on Cloud, and sending to Google**

- **Homewick Cloud never asks the public OpenStreetMap (Overpass) server for places**, whatever the admin switch says
  or was set to before this update: it would send the home's location to about 11 metres. Places on Cloud come only
  from the regional catalogue, which is asked about a broad area. Settings → Data providers and Discover → sources
  say why, with no switch. Places it fetched before stay hidden, not deleted. Self-hosted servers are unchanged.
- **Weather and Ticketmaster get the home's location to about 1 km, not 11 metres** (two decimal places), on every
  server. A forecast or a 40 km event search needs no more.
- **Before "Also send Homewick changes to Google" goes on**, Homewick shows the rule in words (events that include
  you, even with other family members on them, and whole-family events if chosen) and the upcoming events that
  would go to Google right now, with a count, and waits for **Turn on**. The same check appears when a calendar
  newly takes new or whole-family Homewick events. The server refuses these changes without the confirmation,
  and the activity history records who confirmed, when, and how many events matched. Sending stays off by default.

- Homewick Cloud: the regional catalogue is first checked a minute or two after Homewick starts, not six hours
  later, and an area the catalogue is still preparing is retried after the 15 minutes it asks for.
- Homewick Cloud: Ticketmaster, Skiddle and Awin are fetched centrally by Homewick Cloud, so a Cloud household no
  longer sees their switches, the Ticketmaster or Anthropic key boxes, or "Add a Ticketmaster key" in Discover, and
  never calls them itself. Self-hosted is unchanged.
- Discover settings → Plan my day: **Refresh now** next to the regional catalogue line, with when it last updated
  and how many places it has.
- The showcase demo now shows Plan my day in use: a family Saturday on the calendar, a date night Tom has voted on,
  Tom's own rainy-day draft, a past outing with a memory (Remember when / Our year together), challenges with
  progress, Kate's and Tom's stated interests, sample "What Ember picked up" topics and one sample suggestion on
  Today. All fixed samples: the demo never learns from visitors, and wall displays still show nothing personal.
- Fix: "Ten free family outings" now counts days with no entry fees even when lunch, parking or travel cost something.

**Security and privacy** (from a full review of the app)

- **PIN guessing.** Wrong PINs are now counted for each person on each device: five pause that person on that
  device (a minute, doubling to an hour) and twenty in a day block their PIN there for a day, with a notification to
  the admins. A child at the wall display can no longer pause a parent on the parent's own phone. A right PIN no
  longer gives a guesser a fresh start, and the counts survive a restart.
- **New households ask for a setup code.** If you have not set `HOMEWICK_SETUP_TOKEN`, Homewick prints a code in
  its log when it starts (`docker compose logs homewick | grep "Setup code"`) and the first-run page asks for it.
- **The household export** needs the admin's PIN, and leaves out what belongs to one person: what Ember knows about
  them, unshared plans, private albums, private spending, notifications and medicine history.
- **Changing a PIN** signs that person out everywhere else. Two people can no longer have the same name.
- **Subscribed calendar addresses** are shown to grown-ups only. A wall display gets birthdays as day and month,
  never the year.
- **Place reminders** for someone else only work while that person shares their location with you.
- **Children** can change only events they made or are on, and tick chores for today and the past week (grown-ups:
  the past month). Calendar import no longer replaces events that were not imported.
- **Ember** asks before logging a meter reading, adding a renewal, marking a pet's medicine, setting a place reminder
  for someone else, or forgetting something. Written briefings get the same checks as chat. Plans no longer draw on
  what Ember has learned about other people, and a child can only plan days they are going on.
- **Photos and files.** Pictures over 50 megapixels are refused. Location is now removed from WebP photos too. Photo
  files obey "Photos switched off" and a wall display's areas, and browsers check back with the server after an hour.
- **Notifications** are sent only through the browser makers' push services.
- **Outbound requests** (calendar feeds, deal feeds, recipe import, fuel and price-cap feeds) share one check that
  refuses private addresses and connects only to the address it checked. Subscribed calendars are limited to 2 MB.
- **Web app.** Standard security headers and a content security policy; the offline cache keeps only ordinary reads,
  never downloads, and is cleared whenever a session ends; link codes leave the address bar once read.
- **Android app.** A `homewick://connect` link only fills in the address: you press Connect yourself. Saved access
  headers are tied to the address they were entered for. App data is no longer included in Android backups, so a
  restored phone connects and is approved again.
- **Demo servers** refuse uploads, backups, exports, invites and device changes, whatever the app shows.
- **Homewick Cloud.** Home Assistant must be at a public address there, and the host can set a storage limit
  (`HOMEWICK_STORAGE_QUOTA_BYTES`) that an admin cannot raise or remove.
- **Homewick Cloud restore** keeps what was taken away since the backup: a replaced calendar address stays
  replaced, and someone who had been removed comes back without a PIN or admin rights.
- **Installing.** `compose.yaml` now has the `networks:` block the HTTPS guides describe (it was missing, which
  left a proxy untrusted). Build inputs are pinned. New files are no longer readable by every account on the
  machine (`HOMEWICK_UMASK`, default 027).

## 0.9.0

**Ember plans time together.**

- **Plan my day** (Discover, and on Today): say what you want ("Saturday, two of us, £60 all in, no more than
  45 minutes each way, home by five") or pick the details. Up to three plans that really fit, each with a plain
  reason, a timeline (leave and home times, travel, opening hours, breaks), directions, official links and an
  itemised cost for everyone going, with confirmed prices, estimates and unknowns kept apart.
- Change one thing: swap lunch, less walking, make it cheaper, bring the dog, what if it rains. Lock the stops you
  love; undo any change. If nothing else fits, the plan stays as it was and says why.
- Save a private draft, share it, vote, then preview and add it to the calendar. Adding twice never makes two
  entries. Nothing is ever booked or paid for.
- After the day, say how it went if you like: "Didn't go", "Been before", "Would go back", "Never suggest again".
  A cancelled outing never counts against anything.
- Modes for every kind of plan: Surprise me, Family time, Date night, Meet halfway, Bring the dog, Make the most
  of today, We've got an hour, Magic window, On a budget, Free days out, Rainy day, Stay at home, Mystery day
  out and more, each changing what is planned.
- **Settings → What Ember knows about me**: what you have told Ember, what it has picked up, and controls to
  correct, pin, forget, pause or clear it. Learning can be switched off for you or the whole household.
- Challenges (12 dates, ten free family outings, an adventure every season…) that count only outings you mark
  "We went", and Remember when / Our year together, for you only.
- One quiet suggestion at a time on Today ("Saturday looks free"), with quiet hours, how often, and "Stop
  suggesting this". Never on the wall display.
- Ember can plan in chat (`plan_my_day`, `change_plan`); everything still works without any AI.
- New optional place source: OpenStreetMap places (off until an admin switches it on). On Homewick Cloud, a
  shared regional catalogue can be switched on by the operator.
- Upgrading: new tables only; nothing existing is changed or removed. A backup is taken first, as always.

## 0.8.7

- Homewick's files and settings now use the Homewick name: the database is `homewick.db`, backups are
  `homewick-backup-…`, exports are `homewick-export-…`, and settings are `HOMEWICK_…` (the `HEARTH_…` names
  still work).
- Updating from an earlier version copies `hearth.db` to `homewick.db` the first time it starts, checks the
  copy, and keeps `hearth.db` unchanged. Older backups can still be restored.
- The `compose.yaml` for new installs uses a `homewick` service and `homewick-data`/`homewick-backups`
  volumes. Existing installs can keep their current `compose.yaml`; to switch, see "Switching to the 0.8.7
  compose.yaml" in docs/INSTALL.md.
- Sign-ins, paired wall displays, trusted devices, device settings and changes waiting offline all carry
  over to the new names: nobody needs to sign in again. Calendar apps subscribed to the family calendar
  link reload its events once, with new event ids.
- Going back to 0.8.6 or earlier means restoring the "Before updating to 0.8.7" backup as `hearth.db`: see
  "Going back to the previous version" in docs/INSTALL.md.

## 0.8.6

- Much shorter wording across the app: setup guides, long hints and "how it works" notes are gone, and warnings are kept but shorter.
- Integration settings (Google Calendar, Home Assistant, Ticketmaster, AI providers, DVLA) link straight to where you get a key.
- The sample demo guides visitors to Kate, Maya and the plan choices.

## 0.8.5

- Tick off shopping items on Today, and set a shopping day so meal plans fill the shopping list in one tap.
- Invite links can no longer be used to make yourself a grown-up; Home Assistant presence is opt-in.
- Children need their PIN to remove it, and can't delete grown-ups' events, lists or photos.
- Calendar quick add understands "every Monday" and all-day dates; "12,50" means £12.50.
- Locks, alarms and "Nobody is home" are for grown-ups only; new location sharing defaults to grown-ups.
- Vet visit notes go on the calendar event (never on the wall display).
- Plus features are marked before you start; bigger buttons, plainer and much shorter wording throughout.
- New Settings → Help and support, with the help guides and a way to contact support.
- The Licence page says Homewick Cloud is available for UK households, with a link to the plan.

## 0.8.4

- New Medicines area: doses due today, "when needed" limits, stock and refills, and reminders.
- A grown-up's medicines are private to them and the carers they choose; never on the wall display or sent to Ember.
- The "Medicines due" card on Today is off until switched on.

## 0.8.3

- Private or deleted albums disappear at once from screens that had them open.
- Adding a trip, Discover event or vet visit to the calendar twice makes one event, and changes stay in step.
- A date-night reschedule the calendar refuses keeps the original date.
- A misspelt time zone is refused; one already saved is read as Europe/London.
- Free households no longer see a "Try again" for Plus council bins.
- Settings fits narrow phones and larger text; the wall display preview scrolls with the keyboard.

## 0.8.2

- Admins can see and switch each outside data provider under Settings → Integrations → Data providers.
- Weather now comes from MET Norway. Open-Meteo still works with a commercial subscription key.
- Ticketmaster stays available with your own key. Wowcher pages are no longer read.
- Northern Ireland postcodes are not looked up (type your town instead).
- Event listings are never sent to an AI model or read aloud.
- Today offers to install Homewick, then to turn on notifications.

## 0.8.1

- Improved wall display reliability and automatic recovery.
- A small red dot indicates when the wall display is offline.
- Simpler Ember replies and clearer confirmation cards.

## 0.7.1

Released 9 December 2026.

- Introducing Homewick Free and Plus, with an optional 30-day Plus trial.
- Improved household security, PIN protection and trusted-device approvals.
- Improved privacy controls for shared calendar links.
- General fixes and reliability improvements.

**Important before updating:** Use a device already signed in as an admin, confirm your PIN, and approve other devices when prompted. Homewick creates and verifies a backup before updating. If you use a reverse proxy, review [proxy settings](docs/SECURITY.md#reverse-proxies). If you cannot sign in, see [recovery](docs/SECURITY.md#recovery).

This release fixes a security issue affecting access to household data. Update promptly.

New installations start on Free. Eligible existing households retain their features and can request a permanent Plus licence through support. [Compare editions and buy Plus](https://homewick.app/).

## 0.6.3

Released 8 December 2026.

- Improved Ember safeguarding, including parental oversight of children's conversations and alerts.

## 0.6.2

Released 8 December 2026.

- Fixed Ember confirmation cards and improved location-sharing indicators.

## 0.6.1

Released 8 December 2026.

- Improved meal-planning layout, branding and documentation.

## 0.6

Released 8 December 2026.

- Expanded AI provider support, spending controls and customisation for Ember.
- Improved family safety and privacy features.

## 0.5

Released 8 December 2026.

- Verified backups before updates.
- Offline saving, personalised dashboards and wall-display layouts.
- Moving-house planning and quote comparisons.

## 0.4

Released 8 December 2026.

- Docker installation options, calendar improvements and a smoother setup experience.

## 0.3

Released 7 December 2026.

- Homewick branding, verified backups and accessibility improvements.

## 0.2

Released 7 December 2026.

- Expanded household organisation, including meals, pets, trips, money and smart-home integrations.

## 0.1

Released 6 December 2026.

- Initial calendar, lists, chores, photos, bin days and wall display.

For help with installation, updates or licence recovery, see [homewick.app](https://homewick.app/) or contact support@homewick.app.
