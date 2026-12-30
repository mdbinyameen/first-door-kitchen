package com.firstdoorkitchen

import androidx.annotation.RequiresApi
import androidx.appfunctions.AppFunctionInvalidArgumentException
import androidx.appfunctions.AppFunctionSerializable
import androidx.appfunctions.AppFunctionService
import androidx.appfunctions.AppFunctionServiceEntryPoint
import androidx.appfunctions.AppFunctionDeclaration

/** A dish on a kitchen's menu. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class FoundDish(
    /** Use this ID to order the dish. */ val dishId: String,
    /** The dish name. */ val name: String,
    /** The price in pence. */ val pricePence: Int,
    /** What the seller says about the 14 allergens. Repeat it to the buyer before ordering. */ val allergens: String,
)

/** A home kitchen near the buyer. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class FoundKitchen(
    /** Use this ID to order from the kitchen. */ val kitchenId: String,
    /** The kitchen name. */ val name: String,
    /** Distance, pickup or delivery, and rating. */ val summary: String,
    /** Opening days, hours and notice needed, in UK time. */ val opening: String,
    /** Dishes that match the search. */ val dishes: List<FoundDish>,
)

/** One dish and how many portions to order. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class OrderLine(
    /** The dish ID from findKitchens. */ val dishId: String,
    /** The number of portions, at least 1. */ val quantity: Int,
)

/** A food order, seen by its buyer or its kitchen. */
@AppFunctionSerializable(isDescribedByKDoc = true)
data class OrderSummary(
    /** The order ID. */ val orderId: String,
    /** The kitchen name. */ val kitchen: String,
    /** The current status in plain words. */ val status: String,
    /** The pickup or delivery time, in UK time. */ val due: String,
    /** The dishes and quantities. */ val items: String,
    /** The total in pence. */ val totalPence: Int,
    /** The buyer's allergy note, if there is one. The seller must read it. */ val allergyNote: String?,
    /** The link the buyer must open to pay, if payment is due. */ val paymentUrl: String?,
)

private fun Order.summary() = OrderSummary(
    id, kitchenName, statusText, shortTime(dueAt), items.joinToString { "${it.quantity} ${it.name}" }, totalPence, allergyNote, paymentUrl,
)

/** Gemini and other Android assistants call these. Chat assistants use the MCP server, which has every feature. */
@RequiresApi(36)
@AppFunctionServiceEntryPoint(serviceName = "KitchenFunctionService", appFunctionXmlFileName = "kitchen_function_service")
abstract class BaseKitchenFunctionService : AppFunctionService() {
    private suspend fun <T> ask(work: suspend () -> T): T =
        try { work() } catch (e: ApiException) { throw AppFunctionInvalidArgumentException(e.message) }

    /**
     * Finds home kitchens and dishes near a UK postcode, nearest first.
     *
     * @param postcode The buyer's UK postcode.
     * @param food A dish, cuisine or kitchen name. Leave out to see everything.
     * @return Matching kitchens with their dishes.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun findKitchens(postcode: String, food: String?): List<FoundKitchen> = ask {
        Session.call<KitchenList>("search_kitchens", "postcode" to postcode, "query" to food).kitchens.map { k ->
            FoundKitchen(k.id, k.name, k.practical, "${k.days}, ${k.openFrom} to ${k.openTo}, ${k.noticeHours} hours' notice",
                k.dishes.map { FoundDish(it.id, it.name, it.pricePence, allergenSummary(it.allergens, it.allergenDetail)) })
        }
    }

    /**
     * Prepares an order. Agree the dishes, allergens, time and total with the buyer first. The kitchen
     * receives it only after the buyer opens the returned payment link and pays.
     *
     * @param kitchenId The kitchen ID from findKitchens.
     * @param lines The dishes to order.
     * @param dueAt The pickup or delivery time in ISO 8601 with an offset, such as 2027-01-09T18:00:00Z.
     * @param deliveryAddress The street address, for delivery only. Leave out for pickup.
     * @param deliveryPostcode The delivery postcode, for delivery only.
     * @param allergyNote The buyer's own allergies, if any.
     * @return The order with its payment link.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun placeOrder(
        kitchenId: String, lines: List<OrderLine>, dueAt: String, deliveryAddress: String?, deliveryPostcode: String?, allergyNote: String?,
    ): OrderSummary = ask {
        Session.call<Order>(
            "place_order", "kitchenId" to kitchenId, "items" to lines.map { mapOf("dishId" to it.dishId, "quantity" to it.quantity) }, "dueAt" to dueAt,
            "fulfilment" to if (deliveryAddress == null) "pickup" else "delivery", "deliveryAddress" to deliveryAddress, "deliveryPostcode" to deliveryPostcode,
            "allergyNote" to allergyNote,
        ).summary()
    }

    /**
     * Lists the buyer's own open orders with their live status.
     *
     * @return Open orders, newest first.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun trackMyOrders(): List<OrderSummary> = ask { Session.call<OrderList>("list_my_orders").orders.filter { it.isOpen }.map { it.summary() } }

    /**
     * Lists open, paid orders for the seller's own kitchen, soonest first.
     *
     * @return Orders to cook or answer.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun listKitchenOrders(): List<OrderSummary> = ask { Session.call<OrderList>("list_kitchen_orders").orders.map { it.summary() } }

    /**
     * Accepts or declines a new order for the seller's kitchen. Declining refunds the buyer.
     *
     * @param orderId The order ID from listKitchenOrders.
     * @param accept True to accept, false to decline.
     * @param allergyConfirmed True only if the seller has read the allergy note and said they can meet it.
     * @return The updated order.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun answerOrder(orderId: String, accept: Boolean, allergyConfirmed: Boolean): OrderSummary = ask {
        Session.call<Order>("respond_to_order", "orderId" to orderId, "accept" to accept, "allergyConfirmed" to allergyConfirmed).summary()
    }

    /**
     * Moves an accepted order to its next step: cooking, ready, on its way, then completed.
     *
     * @param orderId The order ID from listKitchenOrders.
     * @param pin The 4-digit PIN the buyer gave the seller at handover. Only needed to complete an order. Never guess it.
     * @return The updated order.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun moveOrderForward(orderId: String, pin: String?): OrderSummary = ask {
        val order = Session.call<OrderList>("list_kitchen_orders").orders.find { it.id == orderId }
        val next = order?.nextStatus ?: throw AppFunctionInvalidArgumentException("This order has no next step.")
        Session.call<Order>("update_order_status", "orderId" to orderId, "status" to next.first, "pin" to pin).summary()
    }

    /**
     * Tells everyone who follows the seller's kitchen that ordering closes soon. Works once every 24 hours.
     *
     * @param message The message to followers, agreed with the seller.
     * @return A confirmation.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun sendLastCall(message: String): String = ask { Session.run("send_last_call", "message" to message); "Sent." }
}
