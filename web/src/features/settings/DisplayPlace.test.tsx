import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { areasForPlace, DEFAULT_DISPLAY_PLACE, DISPLAY_PANELS, DISPLAY_PLACES, widgetForPanel, type DisplayPanel } from '@homewick/shared';
import { PlaceChoice, seenOnDisplay } from './DisplayPlace';

const on = () => true;

describe('where a wall display is', () => {
  it('starts on the kitchen or living room, which keeps Photos', () => {
    expect(DEFAULT_DISPLAY_PLACE).toBe('kitchen');
    expect(areasForPlace(DEFAULT_DISPLAY_PLACE, [])).toContain('photos');
  });

  it('never leaves out the area of a panel the display shows', () => {
    for (const place of DISPLAY_PLACES) {
      for (const p of DISPLAY_PANELS) {
        const module = widgetForPanel(p)?.module;
        const areas = areasForPlace(place, [p]);
        if (module && areas) expect(areas, `${place}: ${p}`).toContain(module);
      }
    }
  });

  it('says what a display can see in plain words', () => {
    const panels: DisplayPanel[] = ['clock', 'photos'];
    expect(seenOnDisplay(areasForPlace('hallway', panels), on)).toBe('Calendar, Lists, Photos, weather and bins');
    expect(seenOnDisplay(null, on)).toBe('Calendar, Lists, Chores, Meals, Occasions, Trips, Pets, Photos, Discover, Our home (emergency page), Smart home, weather and bins');
    expect(seenOnDisplay(null, (m) => m === 'lists')).toBe('Calendar, Lists, weather and bins');
  });

  it('offers the three places, and choosing areas by hand only in a display’s own set-up', () => {
    const html = renderToStaticMarkup(<PlaceChoice value="kitchen" onChange={() => undefined} />);
    for (const name of ['Hallway', 'Kitchen or living room', 'Private room']) expect(html).toContain(name);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).not.toContain('myself');
    expect(renderToStaticMarkup(<PlaceChoice value="own" onChange={() => undefined} onOwn={() => undefined} />)).toContain('myself');
  });
});
