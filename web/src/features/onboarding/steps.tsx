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
    intro: 'Check the household name and where home is.',
    hasDataNote: 'Home is set.',
  },
  family: {
    id: 'family',
    title: 'Family members',
    icon: Users,
    intro: 'Add everyone who lives with you.',
    hasDataNote: 'You’ve added people already.',
  },
  permissions: {
    id: 'permissions',
    title: 'Who can do what',
    icon: ShieldCheck,
    intro: 'What each kind of family member can see and change.',
  },
  property: {
    id: 'property',
    title: 'Your home',
    icon: House,
    intro: 'Add the boiler, appliances, bills and regular jobs.',
    hasDataNote: 'Something’s in Our home already.',
  },
  vehicles: {
    id: 'vehicles',
    title: 'Vehicles',
    icon: Car,
    intro: 'For MOT, tax, insurance and service reminders.',
    hasDataNote: 'You’ve added a vehicle.',
  },
  pets: {
    id: 'pets',
    title: 'Pets',
    icon: Dog,
    intro: 'For feeding, walks, medicine and vet reminders.',
    hasDataNote: 'You’ve added a pet.',
  },
  dietary: {
    id: 'dietary',
    title: 'Food and allergies',
    icon: UtensilsCrossed,
    intro: 'Allergies, diets and dislikes for each person.',
    hasDataNote: 'Some preferences are saved.',
  },
  integrations: {
    id: 'integrations',
    title: 'Connect services',
    icon: PlugZap,
    intro: 'Optional extras. Homewick works fine without them.',
    hasDataNote: 'Something is connected.',
  },
  areas: {
    id: 'areas',
    title: 'Which parts to use',
    icon: LayoutGrid,
    intro: 'Switch off anything your family won’t use. Nothing is deleted.',
  },
};
