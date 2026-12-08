import type { ReactNode } from 'react';
import { Car, Cog, Dog, House, LayoutGrid, PlugZap, ShieldCheck, Users, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import type { OnboardingStepId } from '@hearth/shared';

export interface StepDef {
  id: OnboardingStepId;
  title: string;
  icon: LucideIcon;
  /** One or two short sentences. */
  intro: ReactNode;
  /** Shown when the household already has something here. */
  hasDataNote?: string;
}

export const STEPS: Record<OnboardingStepId, StepDef> = {
  household: {
    id: 'household',
    title: 'Your household',
    icon: Cog,
    intro: 'Check the household name and where home is. Homewick uses it for the weather, bank holidays and things to do nearby.',
    hasDataNote: 'Home is set.',
  },
  family: {
    id: 'family',
    title: 'Family members',
    icon: Users,
    intro: 'Add everyone who lives with you. Grown-ups get an invite link and choose their own PIN on their phone; children can be added straight away.',
    hasDataNote: 'You’ve added people already.',
  },
  permissions: {
    id: 'permissions',
    title: 'Who can do what',
    icon: ShieldCheck,
    intro: 'A quick look at what each kind of family member can see and change.',
  },
  property: {
    id: 'property',
    title: 'Your home',
    icon: House,
    intro: 'Add the boiler, appliances, bills and regular jobs, so Homewick can remind you about servicing, warranties and contracts.',
    hasDataNote: 'Something’s in Our home already.',
  },
  vehicles: {
    id: 'vehicles',
    title: 'Vehicles',
    icon: Car,
    intro: 'Add the car (or cars) for MOT, tax, insurance and service reminders.',
    hasDataNote: 'You’ve added a vehicle.',
  },
  pets: {
    id: 'pets',
    title: 'Pets',
    icon: Dog,
    intro: 'Add your pets for feeding, walks, medicine and vet reminders.',
    hasDataNote: 'You’ve added a pet.',
  },
  dietary: {
    id: 'dietary',
    title: 'Food and allergies',
    icon: UtensilsCrossed,
    intro: 'Note allergies, diets and dislikes for each person, so meal plans and Ember’s ideas suit everyone.',
    hasDataNote: 'Some preferences are saved.',
  },
  integrations: {
    id: 'integrations',
    title: 'Connect services',
    icon: PlugZap,
    intro: 'Optional extras: Google Calendar, Ember (Anthropic), bin days from the council, Home Assistant. Homewick works fine without them.',
    hasDataNote: 'Something is connected.',
  },
  areas: {
    id: 'areas',
    title: 'Which parts to use',
    icon: LayoutGrid,
    intro: 'Switch off anything your family won’t use. It disappears from menus, Today and the wall display, and nothing is deleted — switch it back on any time.',
  },
};
