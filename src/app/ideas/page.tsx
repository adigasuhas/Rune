'use client';

import React, { Suspense } from 'react';
import { IdeasView } from './IdeasView';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <IdeasView />
    </Suspense>
  );
}
