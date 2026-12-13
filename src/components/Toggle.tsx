import React from 'react';

interface ToggleProps {
  on: boolean;
  set: (next: boolean) => void;
  label: string;
}

export const Toggle: React.FC<ToggleProps> = ({ on, set, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={() => set(!on)}
    className="sw cursor-pointer"
  />
);
