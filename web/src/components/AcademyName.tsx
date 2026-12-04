import React from 'react';
import { useAcademyName } from '../lib/branding';

/** The academy's name as set in Settings → Academy (a component, so pages can use it after early returns). */
export const AcademyName: React.FC = () => <>{useAcademyName()}</>;
