package expo.modules.t3accesshandoff

internal enum class GatewayWebViewNavigation {
  DROP, WAIT_FOR_ATTACH, WAIT_FOR_MOUNT, LOAD,
}

internal fun decideGatewayWebViewNavigation(
  destroyed: Boolean,
  current: Boolean,
  waitsForMount: Boolean,
  attached: Boolean,
  mountTurnFinished: Boolean,
): GatewayWebViewNavigation = when {
  destroyed || !current -> GatewayWebViewNavigation.DROP
  !waitsForMount -> GatewayWebViewNavigation.LOAD
  !attached -> GatewayWebViewNavigation.WAIT_FOR_ATTACH
  !mountTurnFinished -> GatewayWebViewNavigation.WAIT_FOR_MOUNT
  else -> GatewayWebViewNavigation.LOAD
}
