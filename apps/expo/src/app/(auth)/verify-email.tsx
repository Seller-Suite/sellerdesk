import { Redirect } from 'expo-router';

// Opens the unified sign-in flow from an old authentication link.
export default function LegacyAuthRoute() {
  return <Redirect href="/sign-in" />;
}
