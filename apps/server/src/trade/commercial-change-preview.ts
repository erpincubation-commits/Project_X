import {z} from 'zod';
import {decimalInput} from '@erp/contracts';
import {decimal,units} from '../books/books.service';
import {lineValue} from './trade-common';

// Internal calculation only. This does not approve, persist or apply an amendment.
const quantity=decimalInput(12,6,false),positivePrice=decimalInput(10,6,true);
const inputSchema=z.object({
 ordered:decimalInput(12,6,true),accepted:quantity,currentPrice:positivePrice,
 acceptedValue:decimalInput(22,2,false),proposedRemaining:quantity,proposedPrice:positivePrice
}).strict().refine(value=>units(value.accepted,6)<=units(value.ordered,6),'Accepted quantity cannot exceed ordered quantity.');

export function commercialChangePreview(input:unknown){
 const value=inputSchema.parse(input);
 const currentRemaining=decimal(units(value.ordered,6)-units(value.accepted,6),6);
 const originalRemainingValue=lineValue(currentRemaining,value.currentPrice);
 const proposedRemainingValue=lineValue(value.proposedRemaining,value.proposedPrice);
 const historicValue=units(value.acceptedValue,2);
 return {
  acceptedQuantity:value.accepted,acceptedValue:decimal(historicValue),currentRemaining,
  currentRemainingValue:decimal(originalRemainingValue),proposedRemaining:value.proposedRemaining,
  proposedPrice:value.proposedPrice,proposedRemainingValue:decimal(proposedRemainingValue),
  proposedTotalQuantity:decimal(units(value.accepted,6)+units(value.proposedRemaining,6),6),
  proposedTotalValue:decimal(historicValue+proposedRemainingValue),
  prospectiveValueChange:decimal(proposedRemainingValue-originalRemainingValue)
 };
}
