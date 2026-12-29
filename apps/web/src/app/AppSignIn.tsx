import { useState } from 'react';
import type { StudioPulseClient } from '@studio-pulse/database';
import { Banner, SkeletonLines } from '@studio-pulse/ui';

import { handOver } from '../lib/appSignIn';
import type { AppSignInLink } from '../lib/appSignIn';
import { AuthLayout, OutsideCard } from './AuthLayout';
import { SignIn } from './SignIn';

/**
 * What the desktop app's **Sign in** opens. `client` keeps no session: the one begun here is the
 * app's alone, and whoever is signed in to the website in this browser stays so.
 */
export function AppSignIn({ client, link }: { client: StudioPulseClient; link: AppSignInLink }) {
  const [leaving, setLeaving] = useState(false);

  if (link.step === 'signIn') {
    return leaving ? (
      <AuthLayout>
        <OutsideCard title="Opening Studio Pulse">
          <SkeletonLines lines={2} label="Signing in to the app" />
        </OutsideCard>
      </AuthLayout>
    ) : (
      <SignIn
        client={client}
        note="This signs in the Studio Pulse app on this computer."
        onSession={(session) => setLeaving(handOver(link, client, session))}
      />
    );
  }
  return (
    <AuthLayout>
      {link.step === 'done' ? (
        <OutsideCard title="You’re signed in">
          <Banner tone="success" title="Studio Pulse is ready">You can close this tab.</Banner>
        </OutsideCard>
      ) : (
        <OutsideCard title="Sign in to the app">
          <Banner tone="warning" title="That didn’t work">Go back to Studio Pulse and choose Sign in again.</Banner>
        </OutsideCard>
      )}
    </AuthLayout>
  );
}
