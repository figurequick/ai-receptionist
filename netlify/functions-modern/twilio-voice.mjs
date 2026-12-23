import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/twilio-voice.js';

export default withLambda(legacy.handler);
