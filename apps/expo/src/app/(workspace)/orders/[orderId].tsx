// Order detail route at /orders/:orderId: a thin adapter that hands the order id and the way back to the guarded detail host, which owns session, client, workspace and permission coherence.
import { router, useLocalSearchParams } from 'expo-router';

import { OrderDetailHost } from '@/orders/orderDetailHost';

// Goes back to the screen the seller came from, or to the inbox when the order was opened with no history to return to.
function returnToPreviousScreen() {
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace('/inbox');
}

// Renders the guarded detail host for the order id in the URL.
export default function OrderDetailRoute() {
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  return <OrderDetailHost onBack={returnToPreviousScreen} orderId={orderId} />;
}
