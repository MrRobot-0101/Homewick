import type { ReactNode } from 'react';
import { Car, Cog, Dog, Flame, House, LayoutGrid, PlugZap, ShieldCheck, Users, UtensilsCrossed, type LucideIcon } from 'lucide-react';
import type { OnboardingStepId } from '@homewick/shared';

export interface StepDef {
  id: OnboardingStepId;
  title: string;
  icon: LucideIcon;
  /** One short line, only where it adds something. */
  intro?: ReactNode;
  /** Shown when the household already has something here. */
  hasDataNote?: string;
}

export const STEPS: Record<OnboardingStepId, StepDef> = {
  household: {
    id: 'household',
    title: 'Your household',
    icon: Cog,
    hasDataNote: 'Home is set.',
  },
  family: {
    id: 'family',
    title: 'Family members',
    icon: Users,
    hasDataNote: 'You’ve added people already.',
  },
  permissions: {
    id: 'permissions',
    title: 'Who can do what',
    icon: ShieldCheck,
  },
  property: {
    id: 'property',
    title: 'Your home',
    icon: House,
    hasDataNote: 'Something’s in Our home already.',
  },
  vehicles: {
    id: 'vehicles',
    title: 'Vehicles',
    icon: Car,
    hasDataNote: 'You’ve added a vehicle.',
  },
  pets: {
    id: 'pets',
    title: 'Pets',
    icon: Dog,
    hasDataNote: 'You’ve added a pet.',
  },
  dietary: {
    id: 'dietary',
    title: 'Food and allergies',
    icon: UtensilsCrossed,
    hasDataNote: 'Some preferences are saved.',
  },
  ember: {
    id: 'ember',
    title: 'Ember, the AI assistant',
    icon: Flame,
    intro: 'Optional, and off unless you switch it on.',
    hasDataNote: 'An admin has read the privacy note and agreed.',
  },
  integrations: {
    id: 'integrations',
    title: 'Connect services',
    icon: PlugZap,
    intro: 'All optional.',
    hasDataNote: 'Something is connected.',
  },
  areas: {
    id: 'areas',
    title: 'Which parts to use',
    icon: LayoutGrid,
  },
};
