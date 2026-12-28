import type {
  OrderDeliverer,
  OrderPacker,
  OrderProcessor,
  OrderReturnApprover,
  OrderReturnedToOriginMarker,
  OrderReturnRejecter,
  OrderReturnRequester,
  OrderShipper,
  OrderUnpacker,
} from '../../src/modules/orders/types';

/** Builds a fulfilment step that fails the test if a route reaches it, for tests that mount the order routes without exercising fulfilment. */
function unexpectedStep(name: string) {
  return async (): Promise<never> => {
    throw new Error(`unexpected ${name} call`);
  };
}

/** Fulfilment dependencies for tests that do not drive process, pack, ship or deliver. */
export const UNUSED_FULFILMENT_STEPS: {
  processOrder: OrderProcessor;
  packOrder: OrderPacker;
  shipOrder: OrderShipper;
  deliverOrder: OrderDeliverer;
  unpackOrder: OrderUnpacker;
  returnOrderToOrigin: OrderReturnedToOriginMarker;
  requestReturn: OrderReturnRequester;
  approveReturn: OrderReturnApprover;
  rejectReturn: OrderReturnRejecter;
} = {
  processOrder: unexpectedStep('processOrder'),
  packOrder: unexpectedStep('packOrder'),
  shipOrder: unexpectedStep('shipOrder'),
  deliverOrder: unexpectedStep('deliverOrder'),
  unpackOrder: unexpectedStep('unpackOrder'),
  returnOrderToOrigin: unexpectedStep('returnOrderToOrigin'),
  requestReturn: unexpectedStep('requestReturn'),
  approveReturn: unexpectedStep('approveReturn'),
  rejectReturn: unexpectedStep('rejectReturn'),
};
